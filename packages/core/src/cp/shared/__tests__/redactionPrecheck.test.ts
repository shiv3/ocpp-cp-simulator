import { describe, expect, it } from "vitest";

import { mayHoldNamedSecret } from "@ocpp-cp-simulator/contracts/redactionPrecheck";
import { SENSITIVE_KEY_NAMES } from "@ocpp-cp-simulator/contracts/sensitiveKeyNames";
import { redactSensitiveText, redactWithEveryPass } from "../redaction";
import { CORPUS_FORMS, redactionCorpus } from "./redactionCorpus";

/** Seeds of the parts: 10,000 texts each. */
const PARTS = Array.from({ length: 12 }, (_, i) => i + 1);

describe("the precheck of the text redactor does not show", () => {
  it.each(PARTS)("gives what every pass gives, part %i", (seed) => {
    const redacted = new Array<number>(CORPUS_FORMS).fill(0);
    let index = 0;
    let skipped = 0;
    for (const text of redactionCorpus(seed, 10_000)) {
      const expected = redactWithEveryPass(text);
      if (redactSensitiveText(text) !== expected) {
        throw new Error(
          `differs for ${JSON.stringify(text)}: ${JSON.stringify(redactSensitiveText(text))} and not ${JSON.stringify(expected)}`,
        );
      }
      if (expected !== text) redacted[index % CORPUS_FORMS]! += 1;
      if (!mayHoldNamedSecret(text)) skipped += 1;
      index += 1;
    }
    // Every form must hold real secrets and many texts must take the short way,
    // or the comparison says nothing. Over the parts that is more than 1,000 of
    // each form and more than 40,000 texts.
    expect(Math.min(...redacted)).toBeGreaterThanOrEqual(84);
    expect(skipped).toBeGreaterThanOrEqual(3_334);
  });

  it("lets no spelling of a name through that a pass would redact", () => {
    for (const name of SENSITIVE_KEY_NAMES) {
      for (let at = 0; at < name.length; at += 1) {
        const [before, letter, after] = [
          name.slice(0, at),
          name[at]!,
          name.slice(at + 1),
        ];
        const code = letter.charCodeAt(0).toString(16).padStart(4, "0");
        for (const spelled of [
          `${before}${letter.toUpperCase()}${after}`,
          `${before}-${letter}${after}`,
          `${before}${letter}_-_${after}`,
          `${before}\\u${code}${after}`,
          `${before}${letter === "k" ? "\u212a" : letter}${after}`,
        ]) {
          const text = `Sent: [2,"u1","X",{"${spelled}":"S3CRET"}]`;
          expect(redactWithEveryPass(text)).not.toContain("S3CRET");
          expect(redactSensitiveText(text)).toBe(redactWithEveryPass(text));
        }
      }
    }
  });

  it("skips the passes for the lines of a charging session", () => {
    for (const text of [
      'Sent: [2,"6f1b2c9e-1b7a-4c2e-9a55-0d5d3c8c7f11","MeterValues",{"connectorId":1,"transactionId":7,"meterValue":[{"timestamp":"2026-01-01T00:00:00.000Z","sampledValue":[{"value":"12345","context":"Sample.Periodic","measurand":"Energy.Active.Import.Register","unit":"Wh"}]}]}]',
      'Received: [3,"6f1b2c9e-1b7a-4c2e-9a55-0d5d3c8c7f11",{"currentTime":"2026-01-01T00:00:00.000Z"}]',
      "Connector 1 status changed from Preparing to Charging",
    ]) {
      expect(mayHoldNamedSecret(text)).toBe(false);
    }
  });
});
