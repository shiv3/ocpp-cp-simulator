import { describe, expect, it } from "bun:test";
import { escapeMarkdown, toMarkdown } from "../markdown";
import type { SuiteResult, TemplateResult } from "../runSuite";

const row = (
  id: string,
  outcome: TemplateResult["outcome"],
  extra: Partial<TemplateResult> = {},
): TemplateResult => ({ templateId: id, outcome, durationMs: 1, ...extra });

const suite = (
  results: TemplateResult[],
  extra: Partial<SuiteResult> = {},
): SuiteResult => ({
  version: "OCPP-2.0.1",
  csms: "ws://csms.example/ocpp",
  summary: {
    pass: results.filter((r) => r.outcome === "PASS").length,
    fail: results.filter((r) => r.outcome === "FAIL").length,
    warn: results.filter((r) => r.outcome === "WARN").length,
    skip: results.filter((r) => r.outcome === "SKIP").length,
  },
  results,
  ...extra,
});

describe("escapeMarkdown", () => {
  it("backslash-escapes every character Markdown or HTML acts on", () => {
    expect(escapeMarkdown("[x](http://a) ![i] <b> | # `c` *e* _u_")).toBe(
      "\\[x\\]\\(http\\://a\\) \\!\\[i\\] \\<b\\> \\| \\# \\`c\\` \\*e\\* \\_u\\_",
    );
  });
  it("makes control characters and line breaks visible", () => {
    expect(escapeMarkdown("a\nb\r\u001B[31m")).toBe(
      "a\\\\nb\\\\r\\\\x1b\\[31m",
    );
  });
  it("cuts text over 300 characters", () => {
    const out = escapeMarkdown("x".repeat(400));
    expect(out).toBe(`${"x".repeat(300)}...`);
  });
});

describe("toMarkdown", () => {
  it("has the counts table and no section for a green run", () => {
    const md = toMarkdown(suite([row("cert201-a", "PASS")]));
    expect(md).toContain("## OCPP 2.0.1 suite");
    expect(md).toContain("| 1 | 0 | 0 | 0 |");
    expect(md).not.toContain("### ");
  });
  it("lists FAIL, WARN and SKIP rows with reasons, never PASS rows", () => {
    const md = toMarkdown(
      suite([
        row("p", "PASS"),
        row("f", "FAIL", { reason: "boom" }),
        row("w", "WARN", { reason: "soft" }),
        row("s", "SKIP", { reason: "no hook", specRefs: ["A-1", "A-2"] }),
      ]),
    );
    expect(md).toContain("### FAIL (1)");
    expect(md).toContain("### WARN (1)");
    expect(md).toContain("### SKIP (1)");
    expect(md).toContain("| s | no hook | A\\-1, A\\-2 |");
    expect(md).not.toContain("| p |");
  });
  it("caps a section at 50 rows and counts the rest", () => {
    const rows = Array.from({ length: 53 }, (_, i) =>
      row(`t${i}`, "FAIL", { reason: "x" }),
    );
    const md = toMarkdown(suite(rows));
    expect(md).toContain("### FAIL (53)");
    expect(md).toContain("and 3 more");
    expect(md).not.toContain("| t50 |");
  });
  it("states a setup error and the fail-on-skip gate", () => {
    const md = toMarkdown(
      suite([row("s", "SKIP", { reason: "r" })], {
        setupError: "no connection",
        failOnSkip: true,
      }),
    );
    expect(md).toContain("**The run was not completed.** no connection");
    expect(md).toContain("**FAILED by \\-\\-fail\\-on\\-skip");
  });
  it("redacts before escaping: a secret in a reason does not survive", () => {
    const md = toMarkdown(
      suite([
        row("f", "FAIL", { reason: "connect ws://u:hunter2@h/x failed" }),
      ]),
    );
    expect(md).not.toContain("hunter2");
  });
});
