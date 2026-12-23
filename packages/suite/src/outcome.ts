import type { AssertionRecord, RunResult } from "./driver";

export type Outcome = "PASS" | "FAIL" | "WARN" | "SKIP";

export interface Classified {
  readonly outcome: Outcome;
  readonly reason?: string;
}

export interface ClassifyContext {
  /** The cap the run was given, for the reason of a timeout. */
  readonly timeoutMs?: number;
}

const fail = (reason: string): Classified => ({ outcome: "FAIL", reason });

/**
 * The outcome of one finished run. When in doubt it is FAIL: a run is PASS only
 * when it completed, nothing stopped or lost it, and at least one assertion was
 * evaluated and passed.
 *
 * - FAIL: the run hit the cap and was stopped; the connection dropped without
 *   the template expecting it; the run was stopped or ended in error; the
 *   verdict is FAIL, BLOCKED (the CSMS never sent what the template waits for)
 *   or unknown; or no assertion was evaluated and passed.
 * - SKIP: the template has no assertions, so there is nothing to judge.
 * - WARN: the verdict is PASS and a warning-severity assertion failed.
 * - PASS otherwise.
 */
export function outcomeOf(
  run: RunResult,
  context: ClassifyContext = {},
): Classified {
  if (run.timedOut) {
    const seconds =
      context.timeoutMs === undefined
        ? ""
        : ` after ${Math.round(context.timeoutMs / 1000)} s`;
    return fail(`timed out${seconds}`);
  }
  if (run.connectionLoss) {
    const { count, code, reason } = run.connectionLoss;
    return fail(
      `the connection to the CSMS was lost during the run (${count}x, last code ${code}${reason ? `: ${reason}` : ""})`,
    );
  }
  if (run.stopped) return fail("the run was stopped before its end");
  if (run.executionState !== "completed") {
    return fail(`the run ended in error: ${run.errors[0] ?? "no detail"}`);
  }
  switch (run.verdict) {
    case "FAIL": {
      const failed = run.assertions.filter(isNotPassed);
      return fail(
        failed.length > 0 ? `${failed.length} assertion(s) failed` : "failed",
      );
    }
    case "BLOCKED":
      return fail(
        `blocked: ${run.errors[0] ?? "the run could not reach its assertions"}`,
      );
    case "SKIPPED":
      return { outcome: "SKIP", reason: "no assertions" };
    case "PASS":
      // At least one assertion was evaluated: one passed, or the only
      // problems are warning-severity ones (which is what WARN is for).
      if (
        !run.assertions.some((a) => a.status === "passed") &&
        !(
          run.compatibilityVerdict === "WARNING" &&
          run.assertions.some((a) => isNotPassed(a) && a.severity === "warning")
        )
      ) {
        return fail("no assertion was evaluated and passed");
      }
      return run.compatibilityVerdict === "WARNING"
        ? { outcome: "WARN", reason: "a warning-severity assertion failed" }
        : { outcome: "PASS" };
    default:
      return fail(`unknown verdict: ${String(run.verdict)}`);
  }
}

export function isNotPassed(a: AssertionRecord): boolean {
  return a.status === "failed" || a.status === "blocked";
}
