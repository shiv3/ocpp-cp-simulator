import { describe, expect, it } from "bun:test";
import {
  formatJson,
  formatResultLine,
  formatSummary,
  formatTerminal,
  toJsonReport,
} from "../format";
import type { SuiteResult, TemplateResult } from "../runSuite";
import { run } from "./fakeDriver";

const row = (
  id: string,
  outcome: TemplateResult["outcome"],
  extra: Partial<TemplateResult> = {},
): TemplateResult => ({ templateId: id, outcome, durationMs: 1500, ...extra });

const suite = (
  results: TemplateResult[],
  extra: Partial<SuiteResult> = {},
): SuiteResult => ({
  version: "OCPP-1.6J",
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

describe("formatResultLine", () => {
  it("shows outcome, id and seconds with one decimal", () => {
    expect(formatResultLine(row("cert16-a", "PASS"))).toBe(
      "PASS  cert16-a  (1.5 s)",
    );
  });
  it("appends the reason, and the requirements only for a non-PASS", () => {
    const failed = formatResultLine(
      row("t", "FAIL", { reason: "boom", specRefs: ["A-1", "A-2"] }),
    );
    expect(failed).toBe("FAIL  t  (1.5 s)  boom\n      requirements: A-1, A-2");
    expect(formatResultLine(row("t", "PASS", { specRefs: ["A-1"] }))).toBe(
      "PASS  t  (1.5 s)",
    );
  });
  it("lists the failed assertions with severity and detail", () => {
    const line = formatResultLine(
      row("t", "FAIL", {
        run: run("FAIL", {
          assertions: [
            {
              id: "a1",
              type: "x",
              status: "failed",
              description: "d",
              detail: "got 3",
              severity: "failure",
            },
            {
              id: "a2",
              type: "x",
              status: "blocked",
              description: "d",
              severity: "warning",
            },
            {
              id: "a3",
              type: "x",
              status: "passed",
              description: "d",
              severity: "failure",
            },
          ],
        }),
      }),
    );
    expect(line).toContain("      - a1 [failure]: got 3");
    expect(line).toContain("      - a2 [warning]");
    expect(line).not.toContain("a3");
  });
});

describe("formatSummary", () => {
  it("is the totals line alone for a clean run", () => {
    expect(formatSummary(suite([row("a", "PASS")]))).toBe(
      "OCPP-1.6J against ws://csms.example/ocpp: 1 passed, 0 failed, 0 warned, 0 skipped",
    );
  });
  it("warns about skips with the five most common reasons and counts the rest", () => {
    const rows = Array.from({ length: 7 }, (_, i) =>
      row(`s${i}`, "SKIP", { reason: `reason ${i}` }),
    );
    rows.push(row("s7", "SKIP", { reason: "reason 0" }));
    const out = formatSummary(suite(rows));
    expect(out).toContain("WARNING: 8 of 8 templates were SKIPPED");
    expect(out).toContain("  2 x reason 0");
    expect(out).toContain("  and 2 more reasons");
    expect(out.split("\n").filter((l) => /^ {2}\d+ x /.test(l))).toHaveLength(
      5,
    );
  });
  it("prints the fail-on-skip gate and the setup error", () => {
    const out = formatSummary(
      suite([row("s", "SKIP", { reason: "r" })], {
        failOnSkip: true,
        setupError: "no boot",
      }),
    );
    expect(out).toContain("FAILED by --fail-on-skip: 1 of 1 templates");
    expect(out).toContain("Setup error: no boot\nThe run was not completed.");
  });
  it("does not print credentials of the CSMS URL or secrets in a setup error", () => {
    const out = formatSummary(
      suite([], { setupError: "connect ws://u:hunter2@h:1/x refused" }),
    );
    expect(out).not.toContain("hunter2");
  });
});

describe("formatTerminal", () => {
  it("is every result line, then the summary, ending in a newline", () => {
    const out = formatTerminal(suite([row("a", "PASS"), row("b", "FAIL")]));
    const lines = out.split("\n");
    expect(lines[0]).toStartWith("PASS  a");
    expect(lines[1]).toStartWith("FAIL  b");
    expect(lines[2]).toStartWith("OCPP-1.6J against");
    expect(out.endsWith("\n")).toBe(true);
  });
});

describe("toJsonReport / formatJson", () => {
  it("carries coverage and per-template fields, omitting absent ones", () => {
    const report = toJsonReport(
      suite([
        row("p", "PASS"),
        row("s", "SKIP", { reason: "no hook" }),
        row("f", "FAIL", {
          reason: "x",
          specRefs: ["A-1"],
          run: run("FAIL", { runId: "r9" }),
        }),
      ]),
    ) as { coverage: unknown; results: Array<Record<string, unknown>> };
    expect(report.coverage).toEqual({ selected: 3, evaluated: 2, skipped: 1 });
    expect(report.results[0]).toEqual({
      templateId: "p",
      outcome: "PASS",
      durationMs: 1500,
      assertions: [],
    });
    expect(report.results[1]).toMatchObject({
      reason: "no hook",
      skipReason: "no hook",
    });
    expect(report.results[2]).toMatchObject({
      verdict: "FAIL",
      runId: "r9",
      specRefs: ["A-1"],
    });
    expect(report.results[2]).not.toHaveProperty("skipReason");
  });
  it("adds setupError and the fail-on-skip reason only when they apply", () => {
    const plain = toJsonReport(suite([row("p", "PASS")]));
    expect(plain).not.toHaveProperty("setupError");
    expect(plain).not.toHaveProperty("failOnSkip");
    const gated = toJsonReport(
      suite([row("s", "SKIP", { reason: "r" })], {
        failOnSkip: true,
        setupError: "e",
      }),
    );
    expect(gated).toMatchObject({ failOnSkip: true, setupError: "e" });
    expect(String(gated.exitReason)).toContain("--fail-on-skip");
  });
  it("formatJson is one line of JSON ending in a newline", () => {
    const out = formatJson(suite([row("p", "PASS")]));
    expect(out.endsWith("\n")).toBe(true);
    expect(out.trimEnd().includes("\n")).toBe(false);
    expect(JSON.parse(out).version).toBe("OCPP-1.6J");
  });
});
