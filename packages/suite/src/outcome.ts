import type { AssertionRecord, RunResult } from "./driver";

export type Outcome = "PASS" | "FAIL" | "WARN" | "SKIP";

export interface Classified {
  readonly outcome: Outcome;
  readonly reason?: string;
}

/**
 * The outcome of one finished run.
 *
 * - FAIL: the run hit the cap and was stopped; or the verdict is FAIL, or BLOCKED (the run errored or the CSMS never
 *   sent what the template waits for); the reason says which.
 * - SKIP: the template has no assertions, so there is nothing to judge.
 * - WARN: the verdict is PASS and a warning-severity assertion failed.
 * - PASS otherwise.
 */
export function outcomeOf(run: RunResult): Classified {
  if (run.timedOut) return { outcome: "FAIL", reason: "timed out" };
  switch (run.verdict) {
    case "FAIL": {
      const failed = run.assertions.filter(isNotPassed);
      return {
        outcome: "FAIL",
        reason:
          failed.length > 0 ? `${failed.length} assertion(s) failed` : "failed",
      };
    }
    case "BLOCKED":
      return {
        outcome: "FAIL",
        reason: `blocked: ${run.errors[0] ?? "the run could not reach its assertions"}`,
      };
    case "SKIPPED":
      return { outcome: "SKIP", reason: "no assertions" };
    case "PASS":
      return run.compatibilityVerdict === "WARNING"
        ? { outcome: "WARN", reason: "a warning-severity assertion failed" }
        : { outcome: "PASS" };
  }
}

export function isNotPassed(a: AssertionRecord): boolean {
  return a.status === "failed" || a.status === "blocked";
}
