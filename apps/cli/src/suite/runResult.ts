import type { RunResult } from "@ocpp-cp-simulator/suite/driver";
import type { ScenarioRunResult } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioAssertions";

/** The suite's serialisable record of one scenario run report. */
export function toRunResult(report: ScenarioRunResult): RunResult {
  return {
    runId: report.runId,
    verdict: report.verdict,
    compatibilityVerdict: report.compatibilityVerdict,
    executionState: report.executionState,
    durationMs: report.durationMs,
    assertions: report.assertions,
    transcript: report.transcript,
    errors: report.errors,
    ...(report.stopped ? { stopped: true } : {}),
  };
}
