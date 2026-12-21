import { describe, expect, it } from "bun:test";
import { formatSummary, toJsonReport } from "../format";
import { toHtml } from "../html";
import { toJunit } from "../junit";
import { exitCodeOf, type SuiteResult } from "../runSuite";

const result = (failOnSkip: boolean, skip = 2): SuiteResult => ({
  version: "OCPP-1.6J",
  csms: "ws://csms.example/ocpp",
  summary: { pass: 1, fail: 0, warn: 0, skip },
  results: [
    { templateId: "t-pass", outcome: "PASS", durationMs: 10 },
    ...Array.from({ length: skip }, (_, i) => ({
      templateId: `t-skip-${i}`,
      outcome: "SKIP" as const,
      reason: "the profile has no hook remote_start",
      durationMs: 0,
    })),
  ],
  ...(failOnSkip ? { failOnSkip: true } : {}),
});

describe("--fail-on-skip (#1166 review)", () => {
  it("a skip alone is not a failure by default", () => {
    expect(exitCodeOf(result(false))).toBe(0);
  });
  it("exit 1 when asked and a template was skipped", () => {
    expect(exitCodeOf(result(true))).toBe(1);
  });
  it("exit 0 when asked and nothing was skipped", () => {
    expect(
      exitCodeOf({ ...result(true, 0), results: result(true, 0).results }),
    ).toBe(0);
  });
  it("every output says why the exit status is 1", () => {
    const r = result(true);
    expect(formatSummary(r)).toContain("--fail-on-skip");
    const json = toJsonReport(r);
    expect(json.failOnSkip).toBe(true);
    expect(String(json.exitReason)).toContain("2 of 3");
    const junit = toJunit(r);
    expect(junit).toContain("--fail-on-skip");
    expect(junit).toContain('failures="1"');
    expect(toHtml(r)).toContain("--fail-on-skip");
  });
  it("without the option no output mentions it", () => {
    const r = result(false);
    expect(formatSummary(r)).not.toContain("--fail-on-skip");
    expect(toJsonReport(r).exitReason).toBeUndefined();
    expect(toJunit(r)).not.toContain("--fail-on-skip");
  });
});
