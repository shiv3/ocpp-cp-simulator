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
    ...(report.responseValidation
      ? {
          responseValidation: {
            mode: report.responseValidation.mode,
            checked: report.responseValidation.checked,
            violations: report.responseValidation.violations.map((v) => ({
              kind: v.kind,
              action: v.action,
              uniqueId: v.uniqueId,
              frameRef: v.frameRef,
              issues: v.issues,
            })),
          },
        }
      : {}),
  };
}
