/**
 * #1198: no bundled scenario template names the type `ISO14443` for a token
 * that is not hexadecimal. IdTokenEnumType (OCPP 2.0.1 Part 2, 3.43) limits
 * `ISO14443` to a UID "represented as an array of 4 or 7 bytes in hexadecimal
 * representation"; a new template cannot bring the mismatch back. A token with
 * no named type is typed by its form at the wire (`defaultIdTokenType`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultIdTokenType } from "@ocpp-cp-simulator/contracts/transactionVocabulary";

const scenariosDir = join(dirname(fileURLToPath(import.meta.url)), "scenarios");
const HEX = /^[0-9a-fA-F]+$/;

/** Every `{ idToken, type }` pair and every `{ tagId, idTokenType }` pair. */
function tokenTypePairs(node: unknown, out: Array<[string, unknown]> = []) {
  if (Array.isArray(node)) {
    for (const item of node) tokenTypePairs(item, out);
  } else if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if (typeof o.idToken === "string" && "type" in o) {
      out.push([o.idToken, o.type]);
    }
    if (typeof o.tagId === "string" && "idTokenType" in o) {
      out.push([o.tagId, o.idTokenType]);
    }
    for (const v of Object.values(o)) tokenTypePairs(v, out);
  }
  return out;
}

describe("bundled templates: idToken type fits the token (#1198)", () => {
  const files = readdirSync(scenariosDir).filter((f) => f.endsWith(".json"));

  it.each(files)("%s", (file) => {
    const json = JSON.parse(readFileSync(join(scenariosDir, file), "utf8"));
    const bad = tokenTypePairs(json).filter(
      ([token, type]) => type === "ISO14443" && !HEX.test(token),
    );
    expect(bad).toEqual([]);
  });
});

describe("defaultIdTokenType (#1198)", () => {
  it.each(["04C0A803", "04a1b2c3d4e5f6", "ABCD", "00"])(
    "keeps ISO14443 for the hexadecimal token %s",
    (token) => {
      expect(defaultIdTokenType(token)).toBe("ISO14443");
    },
  );
  it.each(["CERT003", "DEMO-TAG-2", "TAG-T", "04C0A80G", "", "04 C0"])(
    "sends Local for the token %j",
    (token) => {
      expect(defaultIdTokenType(token)).toBe("Local");
    },
  );
});
