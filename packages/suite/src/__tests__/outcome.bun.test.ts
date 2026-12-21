import { describe, expect, it } from "bun:test";
import { outcomeOf } from "../outcome";
import type { RunResult } from "../driver";
import { failed, passedAssertion, run } from "./fakeDriver";

describe("outcomeOf defaults to FAIL when the run did not really complete", () => {
  const cases: Array<[string, RunResult, string]> = [
    [
      "capped by the runner",
      run("PASS", { timedOut: true }),
      "timed out after 3 s",
    ],
    [
      "connection lost",
      run("PASS", { connectionLoss: { count: 2, code: 1006, reason: "gone" } }),
      "connection to the CSMS was lost",
    ],
    ["stopped", run("PASS", { stopped: true }), "stopped"],
    [
      "errored run with a PASS verdict",
      run("PASS", { executionState: "error", errors: ["boom"] }),
      "ended in error: boom",
    ],
    [
      "PASS without any assertion record",
      run("PASS", { assertions: [] }),
      "no assertion was evaluated",
    ],
    [
      "PASS with only skipped assertions",
      run("PASS", { assertions: [{ ...passedAssertion, status: "skipped" }] }),
      "no assertion was evaluated",
    ],
    ["verdict missing", run(undefined as never), "unknown verdict"],
    ["verdict unknown", run("MAYBE" as never), "unknown verdict"],
    [
      "FAIL",
      run("FAIL", { assertions: [failed("a")] }),
      "1 assertion(s) failed",
    ],
    ["BLOCKED", run("BLOCKED", { errors: ["no call"] }), "blocked: no call"],
  ];
  for (const [name, input, reason] of cases) {
    it(name, () => {
      const result = outcomeOf(input, { timeoutMs: 3000 });
      expect(result.outcome).toBe("FAIL");
      expect(result.reason).toContain(reason);
    });
  }

  it("PASS, WARN and SKIP stay what they were", () => {
    expect(outcomeOf(run("PASS")).outcome).toBe("PASS");
    expect(
      outcomeOf(run("PASS", { compatibilityVerdict: "WARNING" })).outcome,
    ).toBe("WARN");
    expect(outcomeOf(run("SKIPPED", { assertions: [] })).outcome).toBe("SKIP");
  });
});
