import { describe, expect, it } from "bun:test";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { formatJson, formatSummary, formatTerminal } from "../format";
import { toHtml } from "../html";
import { toJunit } from "../junit";
import { createRedactor, redactResult } from "../redact";
import { exitCodeOf, runSuite, type SuiteResult } from "../runSuite";
import { fakeDriver, run, template } from "./fakeDriver";

// The secrets that used to be able to damage the output: words the output is
// made of (FAIL, test, pass), a number (0) and one full of markup characters.
const SECRETS = ["FAIL", "test", "pass", "0", `a"<&>'\\]]>b`];

async function sample(secret: string): Promise<SuiteResult> {
  const text = `the CSMS said ${secret} and ${secret}`;
  const { driver } = fakeDriver({
    templates: [
      template("cert16-fail"),
      template("cert16-pass"),
      template("cert16-skip", { assertionCount: 0 }),
    ],
    runs: {
      "cert16-fail": run("FAIL", {
        assertions: [
          {
            id: "a1",
            type: "ocpp_present",
            status: "failed",
            description: text,
            detail: text,
            severity: "failure",
            frameRefs: [0],
          },
        ],
        transcript: [
          {
            seq: 0,
            ts: "2026-12-21T10:00:00.000Z",
            direction: "recv",
            kind: "callerror",
            uniqueId: "u0",
            errorCode: "SecurityError",
            errorDescription: text,
          },
        ],
        errors: [text],
      }),
    },
  });
  return runSuite({
    driver,
    version: "OCPP-1.6J",
    csms: "wss://csms.example/ocpp",
    gate: { sleep: async () => undefined },
  });
}

describe("redaction never changes outcome, counts, exit code or markup (#1165)", () => {
  for (const secret of SECRETS) {
    it(`secret ${JSON.stringify(secret)}`, async () => {
      const result = await sample(secret);
      const redact = createRedactor([secret]);
      const before = JSON.stringify(result);
      expect(exitCodeOf(result)).toBe(1);

      // JSON: still parses, same outcomes and counts, the secret is gone from
      // the free text.
      const json = JSON.parse(formatJson(result, redact)) as {
        summary: SuiteResult["summary"];
        results: Array<{
          templateId: string;
          outcome: string;
          assertions: Array<{ id: string }>;
        }>;
      };
      expect(json.summary).toEqual(result.summary);
      expect(json.results.map((r) => [r.templateId, r.outcome])).toEqual(
        result.results.map((r) => [r.templateId, r.outcome]),
      );
      expect(json.results[0].assertions[0].id).toBe("a1");
      expect(JSON.stringify(json.results[0].assertions)).toContain(
        "[redacted]",
      );

      // JUnit: well-formed, same counts and element names.
      const xml = toJunit(result, redact);
      expect(XMLValidator.validate(xml)).toBe(true);
      const doc = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
      }).parse(xml) as {
        testsuites: Record<string, string> & {
          testsuite: Record<string, string>;
        };
      };
      expect(doc.testsuites["@_tests"]).toBe("3");
      expect(doc.testsuites["@_failures"]).toBe("1");
      expect(doc.testsuites.testsuite["@_skipped"]).toBe("1");
      expect(xml).toContain('type="AssertionFailed"');

      // HTML: the outcome labels and classes are still there.
      const html = toHtml(result, redact);
      expect(html).toContain('<td class="FAIL">FAIL</td>');
      expect(html).toContain('<td class="PASS">PASS</td>');

      // Terminal: the labels are still there.
      const terminal = formatTerminal(result, redact);
      expect(terminal).toContain("FAIL  cert16-fail");
      expect(terminal).toContain("PASS  cert16-pass");
      expect(formatSummary(result, redact)).toContain(
        "1 passed, 1 failed, 0 warned, 1 skipped",
      );

      // The secret is gone from the free text of the redacted result, which
      // is the data every renderer starts from.
      const redacted = redactResult(result, redact);
      expect(redacted.results[0].run?.errors[0]).toBe(
        "the CSMS said [redacted] and [redacted]",
      );
      expect(redacted.results[0].run?.transcript[0].errorDescription).toBe(
        "the CSMS said [redacted] and [redacted]",
      );
      // The input itself was not touched.
      expect(JSON.stringify(result)).toBe(before);
    });
  }
});
