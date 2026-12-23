import { describe, expect, it } from "bun:test";
import type { RunResult } from "@ocpp-cp-simulator/suite/driver";
import type {
  ResponseValidationReport,
  ResponseViolation,
} from "@ocpp-cp-simulator/core/cp/application/verification/csmsResponseValidation";
import { RESPONSE_SCHEMA_ASSERTION_ID } from "@ocpp-cp-simulator/core/cp/application/verification/csmsResponseValidation";
import { judgeBootAnswers, withBootValidation } from "../responseJudge";

const violation = (
  action: string,
  extra: Partial<ResponseViolation> = {},
): ResponseViolation => ({
  kind: "schema",
  action,
  uniqueId: "u1",
  frameRef: -1,
  callRef: -1,
  issues: ["interval is required"],
  ...extra,
});

const run = (extra: Partial<RunResult> = {}): RunResult => ({
  runId: "r1",
  verdict: "PASS",
  compatibilityVerdict: "PASS",
  executionState: "completed",
  durationMs: 5,
  assertions: [
    {
      id: "ok",
      type: "ocpp_present",
      status: "passed",
      description: "ok",
      severity: "failure",
    },
  ],
  transcript: [],
  errors: [],
  ...extra,
});

const report = (
  mode: ResponseValidationReport["mode"],
  violations: ResponseViolation[] = [],
): ResponseValidationReport => ({
  mode,
  checked: 3,
  unmatched: 0,
  violations,
});

describe("judgeBootAnswers", () => {
  it("is empty for no frames and for a version without JSON frames", () => {
    expect(judgeBootAnswers([], "OCPP-1.6J")).toEqual([]);
    expect(judgeBootAnswers([], "OCPP-1.5-SOAP")).toEqual([]);
  });
});

describe("withBootValidation", () => {
  it("returns the run as it is when there is no report and no boot violation", () => {
    const r = run();
    expect(withBootValidation(r, undefined, [], "failing")).toBe(r);
  });

  it("records the core report when there is no boot violation, leaving verdicts alone", () => {
    const out = withBootValidation(run(), report("failing"), [], "failing");
    expect(out.verdict).toBe("PASS");
    expect(out.assertions).toHaveLength(1);
    expect(out.responseValidation).toEqual({
      mode: "failing",
      checked: 3,
      violations: [],
    });
  });

  it("failing mode: a boot violation turns a PASS into a FAIL with a failure assertion", () => {
    const out = withBootValidation(
      run(),
      report("failing"),
      [violation("BootNotification")],
      "failing",
    );
    expect(out.verdict).toBe("FAIL");
    const added = out.assertions.find(
      (a) => a.id === RESPONSE_SCHEMA_ASSERTION_ID,
    );
    expect(added).toMatchObject({ status: "failed", severity: "failure" });
    expect(added?.detail).toContain("BootNotification u1");
    expect(out.responseValidation?.violations).toHaveLength(1);
  });

  it("warning mode: PASS stays PASS, the compatibility verdict becomes WARNING", () => {
    const out = withBootValidation(
      run(),
      report("warning"),
      [violation("BootNotification")],
      "warning",
    );
    expect(out.verdict).toBe("PASS");
    expect(out.compatibilityVerdict).toBe("WARNING");
    expect(
      out.assertions.find((a) => a.id === RESPONSE_SCHEMA_ASSERTION_ID)
        ?.severity,
    ).toBe("warning");
  });

  it("report mode: violations are recorded but nothing is judged", () => {
    const out = withBootValidation(
      run(),
      report("report"),
      [violation("BootNotification")],
      // "report" is the core report's mode; the suite option has no such value.
      undefined,
    );
    expect(out.verdict).toBe("PASS");
    expect(out.compatibilityVerdict).toBe("PASS");
    expect(out.assertions).toHaveLength(1);
    expect(out.responseValidation?.violations).toHaveLength(1);
  });

  it("without a core report the given mode applies, defaulting to report", () => {
    expect(
      withBootValidation(
        run(),
        undefined,
        [violation("BootNotification")],
        "failing",
      ).verdict,
    ).toBe("FAIL");
    const out = withBootValidation(
      run(),
      undefined,
      [violation("BootNotification")],
      undefined,
    );
    expect(out.verdict).toBe("PASS");
    expect(out.responseValidation?.mode).toBe("report");
    expect(out.responseValidation?.checked).toBe(0);
  });

  it("replaces the run's own response-schema assertion instead of duplicating it", () => {
    const own = {
      id: RESPONSE_SCHEMA_ASSERTION_ID,
      type: "response_schema",
      status: "failed" as const,
      description: "old",
      severity: "failure" as const,
    };
    const out = withBootValidation(
      run({ assertions: [own] }),
      report("failing", [violation("Heartbeat", { frameRef: 4 })]),
      [violation("BootNotification")],
      "failing",
    );
    const same = out.assertions.filter(
      (a) => a.id === RESPONSE_SCHEMA_ASSERTION_ID,
    );
    expect(same).toHaveLength(1);
    expect(same[0]?.description).not.toBe("old");
    // boot violations come first, then the run's own
    expect(out.responseValidation?.violations.map((v) => v.action)).toEqual([
      "BootNotification",
      "Heartbeat",
    ]);
  });

  it("a SKIPPED compatibility verdict also becomes WARNING in warning mode; FAIL stays", () => {
    const skipped = withBootValidation(
      run({ compatibilityVerdict: "SKIPPED" }),
      report("warning"),
      [violation("BootNotification")],
      "warning",
    );
    expect(skipped.compatibilityVerdict).toBe("WARNING");
    const failed = withBootValidation(
      run({ verdict: "FAIL" }),
      report("failing"),
      [violation("BootNotification")],
      "failing",
    );
    expect(failed.verdict).toBe("FAIL");
  });
});
