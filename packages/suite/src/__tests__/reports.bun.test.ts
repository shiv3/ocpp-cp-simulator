import { describe, expect, it } from "bun:test";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { toHtml } from "../html";
import { toJunit } from "../junit";
import { createRedactor } from "../redact";
import { runSuite, type SuiteResult } from "../runSuite";
import { suiteOfSingleRun } from "../singleRun";
import type { AssertionRecord, FrameRecord } from "../driver";
import { fakeDriver, run, template } from "./fakeDriver";

const hostile = `<script>alert(1)</script> "quoted" 'single' & ]]> <!-- x --> \u0000\u0008\uD800 end`;

function frame(seq: number, extra: Partial<FrameRecord> = {}): FrameRecord {
  return {
    seq,
    ts: "2026-12-21T10:00:00.000Z",
    direction: "recv",
    kind: "call",
    uniqueId: `u${seq}`,
    action: "Reset",
    payload: { type: "Hard" },
    ...extra,
  };
}

const failedAssertion: AssertionRecord = {
  id: "a-fail",
  type: "ocpp_present",
  status: "failed",
  description: `expects ${hostile}`,
  detail: `got ${hostile}`,
  severity: "failure",
  frameRefs: [5],
};
const warnAssertion: AssertionRecord = {
  id: "a-warn",
  type: "payload_match",
  status: "failed",
  description: "optional field",
  detail: "missing",
  severity: "warning",
};

async function sample(): Promise<SuiteResult> {
  const transcript = Array.from({ length: 12 }, (_, i) =>
    frame(
      i,
      i === 5
        ? {
            kind: "callerror",
            errorCode: "SecurityError",
            errorDescription: hostile,
            action: undefined,
          }
        : {},
    ),
  );
  const { driver } = fakeDriver({
    templates: [
      template("cert16-pass"),
      template("cert16-fail"),
      template(`cert16-"hostile"<&>`),
      template("cert16-warn"),
      template("cert16-skip", { assertionCount: 0 }),
    ],
    runs: {
      "cert16-fail": run("FAIL", {
        assertions: [failedAssertion],
        transcript,
        durationMs: 1234,
      }),
      [`cert16-"hostile"<&>`]: run("BLOCKED", { errors: [hostile] }),
      "cert16-warn": run("PASS", {
        compatibilityVerdict: "WARNING",
        assertions: [warnAssertion],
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

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
});

describe("toJunit", () => {
  it("is well-formed XML with one testsuite per version and one testcase per template", async () => {
    const xml = toJunit(await sample());
    expect(XMLValidator.validate(xml)).toBe(true);
    const doc = parser.parse(xml) as {
      testsuites: {
        "@_tests": string;
        "@_failures": string;
        testsuite: {
          "@_name": string;
          "@_skipped": string;
          testcase: Array<Record<string, unknown>>;
        };
      };
    };
    expect(doc.testsuites["@_tests"]).toBe("5");
    expect(doc.testsuites["@_failures"]).toBe("2");
    // `skipped` is an attribute of <testsuite> only (JUnit schema, review 2).
    expect(doc.testsuites).not.toHaveProperty("@_skipped");
    expect(doc.testsuites.testsuite["@_skipped"]).toBe("1");
    expect(doc.testsuites.testsuite["@_name"]).toBe("OCPP 1.6");
    const cases = doc.testsuites.testsuite.testcase;
    expect(cases).toHaveLength(5);
    expect(cases[1].failure).toBeDefined();
    expect(cases[3]["system-out"]).toBeDefined();
    expect(cases[4].skipped).toBeDefined();
  });

  it("puts the failed assertion and the frames it points at in the failure", async () => {
    const xml = toJunit(await sample());
    expect(xml).toContain('type="AssertionFailed"');
    expect(xml).toContain("a-fail [failure]");
    expect(xml).toContain(
      "#5 2026-12-21T10:00:00.000Z recv callerror SecurityError",
    );
  });

  it("escapes hostile CSMS text: nothing of it is markup, and the XML stays valid", async () => {
    const xml = toJunit(await sample());
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).not.toContain("<script>");
    expect(xml).not.toContain("<!--");
    expect(xml).not.toContain("]]>");
    // eslint-disable-next-line no-control-regex
    expect(xml).not.toMatch(/[\u0000\u0008]/);
    expect(xml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // The template id with quotes and angle brackets is an attribute value.
    expect(xml).toContain('name="cert16-&quot;hostile&quot;&lt;&amp;&gt;"');
    const doc = parser.parse(xml) as {
      testsuites: { testsuite: { testcase: Array<Record<string, unknown>> } };
    };
    expect(doc.testsuites.testsuite.testcase[2]["@_name"]).toBe(
      'cert16-"hostile"<&>',
    );
  });

  it("reports a setup error as an errored testcase", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-a")],
      boot: () => [{ status: "Rejected", intervalSeconds: 0 }],
    });
    const result = await runSuite({
      driver,
      version: "OCPP-1.6J",
      csms: "wss://c/x",
    });
    const xml = toJunit(result);
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).toContain('errors="1"');
    expect(xml).toContain('type="SetupError"');
  });

  it("renders one run as a suite of one testcase", () => {
    const xml = toJunit(
      suiteOfSingleRun({
        version: "OCPP-2.0.1",
        templateId: "cert201-x",
        run: run("FAIL", { assertions: [failedAssertion] }),
      }),
    );
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).toContain('<testsuite name="OCPP 2.0.1"');
    expect(xml).toContain('name="cert201-x"');
    expect(xml).toContain("<failure ");
  });

  it("removes secrets from the finished document", async () => {
    const xml = toJunit(await sample(), createRedactor(["alert"]));
    expect(xml).not.toContain("alert");
  });
});

describe("toHtml", () => {
  it("is one offline page: no script, no external asset, a CSP that forbids both", async () => {
    const html = toHtml(await sample());
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<(?:link|img|iframe|object|embed)\b/i);
    expect(html).not.toMatch(/(?:src|href)=/i);
    expect(html).not.toMatch(/url\(/i);
    expect(html).not.toMatch(/https?:\/\/(?!csms\.example)/);
  });

  it("lists every template with its outcome and the frames around a failure", async () => {
    const html = toHtml(await sample());
    for (const id of [
      "cert16-pass",
      "cert16-fail",
      "cert16-warn",
      "cert16-skip",
    ]) {
      expect(html).toContain(id);
    }
    expect(html).toContain('class="FAIL"');
    expect(html).toContain('class="SKIP"');
    expect(html).toContain("<details>");
    // 10 frames around the pointed-at #5, which is highlighted.
    expect((html.match(/ recv /g) ?? []).length).toBeGreaterThanOrEqual(10);
    expect(html).toContain('<span class="ref">#5 ');
  });

  it("escapes hostile CSMS text everywhere it can appear", async () => {
    const html = toHtml(await sample());
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<!-- x -->");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("cert16-&quot;hostile&quot;&lt;&amp;&gt;");
    // The id with an attribute-breaking quote never closes an attribute.
    expect(html).not.toContain('"hostile"');
  });

  it("shows a setup error prominently", async () => {
    const { driver } = fakeDriver({
      templates: [template("cert16-a")],
      boot: () => [{ status: "Rejected", intervalSeconds: 0 }],
    });
    const html = toHtml(
      await runSuite({ driver, version: "OCPP-1.6J", csms: "wss://c/x" }),
    );
    expect(html).toContain("The run was not completed");
  });
});
