import type {
  AssertionRecord,
  ResponseValidationRecord,
  RunResult,
  SuiteValidationMode,
} from "@ocpp-cp-simulator/suite/driver";
import {
  RESPONSE_SCHEMA_ASSERTION_ID,
  responseViolationAssertion,
  validateCsmsResponses,
  type ResponseValidationReport,
  type ResponseViolation,
} from "@ocpp-cp-simulator/core/cp/application/verification/csmsResponseValidation";
import {
  parseFrameMessage,
  type Frame,
} from "@ocpp-cp-simulator/core/cp/application/verification/ocpp";

/** The wire frames of a station's log lines, in order (`Sent:` / `Received:`). */
export function frameOfLog(message: string): Frame | null {
  return parseFrameMessage(message, new Date().toISOString());
}

/**
 * The BootNotification answers among the frames captured before a run. The
 * run's own check (#1167) judges only frames captured during it, and the
 * answer to BootNotification arrives in the setup gate, before; this applies
 * the same function, `validateCsmsResponses`, to those frames.
 */
export function judgeBootAnswers(
  frames: readonly Frame[],
  ocppVersion: string,
): ResponseViolation[] {
  const found = validateCsmsResponses(frames, ocppVersion);
  if (!found) return [];
  // The refs point into the frames before the run, not into the run's
  // transcript: -1 says so and highlights nothing.
  return found.violations
    .filter((v) => v.action === "BootNotification")
    .map((v) => ({ ...v, frameRef: -1, callRef: -1 }));
}

const record = (
  report: ResponseValidationReport,
): ResponseValidationRecord => ({
  mode: report.mode,
  checked: report.checked,
  violations: report.violations.map((v) => ({
    kind: v.kind,
    action: v.action,
    uniqueId: v.uniqueId,
    frameRef: v.frameRef,
    issues: v.issues,
  })),
});

/**
 * Adds the BootNotification violations to a finished run with the same rule
 * the run applied to its own: `failing` turns a PASS into a FAIL, `warning`
 * into a WARNING, through the same assertion core writes. Without boot
 * violations the run is returned as it is.
 */
export function withBootValidation(
  run: RunResult,
  coreReport: ResponseValidationReport | undefined,
  bootViolations: readonly ResponseViolation[],
  mode: SuiteValidationMode | undefined,
): RunResult {
  if (coreReport === undefined && bootViolations.length === 0) return run;
  const merged: ResponseValidationReport = {
    mode: coreReport?.mode ?? mode ?? "report",
    checked: coreReport?.checked ?? 0,
    unmatched: coreReport?.unmatched ?? 0,
    violations: [...bootViolations, ...(coreReport?.violations ?? [])],
  };
  if (bootViolations.length === 0 || merged.mode === "report") {
    return { ...run, responseValidation: record(merged) };
  }
  const assertion = responseViolationAssertion(merged);
  const assertions: AssertionRecord[] = run.assertions.filter(
    (a) => a.id !== RESPONSE_SCHEMA_ASSERTION_ID,
  );
  if (assertion) {
    assertions.push({
      id: assertion.id,
      type: assertion.type,
      status: "failed",
      description: assertion.description,
      ...(assertion.detail === undefined ? {} : { detail: assertion.detail }),
      severity: assertion.severity === "failure" ? "failure" : "warning",
      ...(assertion.frameRefs ? { frameRefs: assertion.frameRefs } : {}),
    });
  }
  const failing = merged.mode === "failing";
  return {
    ...run,
    assertions,
    verdict: failing && run.verdict === "PASS" ? "FAIL" : run.verdict,
    compatibilityVerdict:
      !failing &&
      (run.compatibilityVerdict === "PASS" ||
        run.compatibilityVerdict === "SKIPPED")
        ? "WARNING"
        : run.compatibilityVerdict,
    responseValidation: record(merged),
  };
}
