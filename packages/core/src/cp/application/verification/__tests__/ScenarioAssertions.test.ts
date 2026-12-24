import { describe, it, expect } from "vitest";
import {
  evaluateAssertions,
  computeVerdict,
  computeVerdictSummary,
} from "../ScenarioAssertions";
import type { CallFrame, CallResultFrame, Frame } from "../ocpp";
import type {
  AssertionResult,
  AssertionSpec,
  AssertionSeverity,
} from "../../scenario/ScenarioTypes";

/** Builds a synthetic wire transcript covering every assertion type this
 *  module supports, in a plausible OCPP wire order:
 *
 *   0. sent    CALL       BootNotification
 *   1. received CALLRESULT (Accepted)                       -- answers 0
 *   2. sent    CALL       StatusNotification (Preparing)
 *   3. received CALL      RemoteStartTransaction
 *   4. sent    CALLRESULT (Accepted)                        -- answers 3
 *   5. sent    CALL       StatusNotification (Charging)
 *   6. sent    CALL       StartTransaction
 *   7. received CALLRESULT (idTagInfo.status Accepted)      -- answers 6
 *   8. sent    CALL       MeterValues
 */
function call(
  direction: "sent" | "received",
  uniqueId: string,
  action: string,
  payload: unknown,
): CallFrame {
  return {
    kind: "call",
    direction,
    uniqueId,
    action,
    payload,
    timestamp: "2026-07-13T00:00:00.000Z",
    raw: `${direction === "sent" ? "Sent" : "Received"}: [2,"${uniqueId}","${action}",...]`,
  };
}

function result(
  direction: "sent" | "received",
  uniqueId: string,
  payload: unknown,
): CallResultFrame {
  return {
    kind: "callresult",
    direction,
    uniqueId,
    payload,
    timestamp: "2026-07-13T00:00:01.000Z",
    raw: `${direction === "sent" ? "Sent" : "Received"}: [3,"${uniqueId}",...]`,
  };
}

function buildTranscript(): Frame[] {
  return [
    call("sent", "b1", "BootNotification", { chargePointVendor: "V" }), // 0
    result("received", "b1", { status: "Accepted" }), // 1
    call("sent", "s1", "StatusNotification", {
      connectorId: 1,
      status: "Preparing",
    }), // 2
    call("received", "r1", "RemoteStartTransaction", {
      connectorId: 1,
      idTag: "TAG1",
    }), // 3
    result("sent", "r1", { status: "Accepted" }), // 4
    call("sent", "s2", "StatusNotification", {
      connectorId: 1,
      status: "Charging",
    }), // 5
    call("sent", "st1", "StartTransaction", {
      connectorId: 1,
      idTag: "TAG1",
      meterStart: 0,
    }), // 6
    result("received", "st1", {
      idTagInfo: { status: "Accepted" },
      transactionId: 1,
    }), // 7
    call("sent", "mv1", "MeterValues", { connectorId: 1, transactionId: 1 }), // 8
  ];
}

function evalOne(
  spec: AssertionSpec,
  frames: Frame[] = buildTranscript(),
): AssertionResult {
  const [r] = evaluateAssertions([spec], frames);
  return r;
}

describe("evaluateAssertions", () => {
  it("ocpp_sent: passes when the action was sent, fails otherwise", () => {
    expect(
      evalOne({ id: "a1", type: "ocpp_sent", action: "BootNotification" })
        .status,
    ).toBe("passed");
    expect(
      evalOne({ id: "a2", type: "ocpp_sent", action: "Reset" }).status,
    ).toBe("failed");
  });

  it("ocpp_sent: malformed (missing action) fails with a detail, not a throw", () => {
    const r = evalOne({ id: "a3", type: "ocpp_sent" });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/requires 'action'/);
  });

  it("ocpp_received: passes when the action was received, fails otherwise", () => {
    expect(
      evalOne({
        id: "b1",
        type: "ocpp_received",
        action: "RemoteStartTransaction",
      }).status,
    ).toBe("passed");
    expect(
      evalOne({ id: "b2", type: "ocpp_received", action: "ReserveNow" }).status,
    ).toBe("failed");
  });

  it("ocpp_absent: passes when the action was never sent (default direction), fails when it was", () => {
    expect(
      evalOne({ id: "c1", type: "ocpp_absent", action: "Reset" }).status,
    ).toBe("passed");
    expect(
      evalOne({ id: "c2", type: "ocpp_absent", action: "StatusNotification" })
        .status,
    ).toBe("failed");
  });

  it("ocpp_absent: respects an explicit direction", () => {
    // RemoteStartTransaction was received, not sent -- absent on "sent" passes.
    expect(
      evalOne({
        id: "c3",
        type: "ocpp_absent",
        action: "RemoteStartTransaction",
        direction: "sent",
      }).status,
    ).toBe("passed");
  });

  it("response_status: default direction 'received', pairs the CALLRESULT by uniqueId", () => {
    expect(
      evalOne({
        id: "d1",
        type: "response_status",
        action: "RemoteStartTransaction",
        status: "Accepted",
      }).status,
    ).toBe("passed");
    const failing = evalOne({
      id: "d2",
      type: "response_status",
      action: "RemoteStartTransaction",
      status: "Rejected",
    });
    expect(failing.status).toBe("failed");
    expect(failing.detail).toMatch(/expected status=Rejected/);
  });

  it("response_status: malformed (missing status) fails with a detail", () => {
    const r = evalOne({
      id: "d3",
      type: "response_status",
      action: "RemoteStartTransaction",
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/requires 'action' and 'status'/);
  });

  it("response_status: a statuses list passes for any listed status (schema 1.14)", () => {
    const base = {
      type: "response_status" as const,
      action: "RemoteStartTransaction",
    };
    expect(
      evalOne({ id: "l1", ...base, statuses: ["Rejected", "Accepted"] }).status,
    ).toBe("passed");
    const failing = evalOne({
      id: "l2",
      ...base,
      statuses: ["Rejected", "Unlocked"],
    });
    expect(failing.status).toBe("failed");
    expect(failing.detail).toMatch(/one of Rejected \| Unlocked/);
  });

  it("response_status: statuses is malformed when empty, with a non-string, or with status", () => {
    const base = {
      type: "response_status" as const,
      action: "RemoteStartTransaction",
    };
    for (const bad of [
      { statuses: [] },
      { statuses: [1] as unknown as string[] },
      { statuses: ["Accepted"], status: "Accepted" },
    ]) {
      const r = evalOne({ id: "l3", ...base, ...bad });
      expect(r.status).toBe("failed");
      expect(r.detail).toMatch(/non-empty 'statuses' list/);
    }
  });

  it("idtag_info_status does not take a statuses list together with status", () => {
    const r = evalOne({
      id: "l4",
      type: "idtag_info_status",
      action: "StartTransaction",
      status: "Accepted",
      statuses: ["Accepted"],
    });
    expect(r.status).toBe("failed");
  });

  it("idtag_info_status with statuses passes when the status is any of them", () => {
    expect(
      evalOne({
        id: "l5",
        type: "idtag_info_status",
        action: "StartTransaction",
        statuses: ["Invalid", "Accepted"],
      }).status,
    ).toBe("passed");
    const r = evalOne({
      id: "l6",
      type: "idtag_info_status",
      action: "StartTransaction",
      statuses: ["Invalid", "Unknown"],
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/one of Invalid \| Unknown/);
    for (const bad of [{ statuses: [] }, { statuses: [""] }]) {
      const m = evalOne({
        id: "l7",
        type: "idtag_info_status",
        action: "StartTransaction",
        ...bad,
      } as AssertionSpec);
      expect(m.status).toBe("failed");
      expect(m.detail).toMatch(/non-empty 'statuses' list/);
    }
  });

  it("idtag_info_status: default direction 'sent', checks payload.idTagInfo.status", () => {
    expect(
      evalOne({
        id: "e1",
        type: "idtag_info_status",
        action: "StartTransaction",
        status: "Accepted",
      }).status,
    ).toBe("passed");
    expect(
      evalOne({
        id: "e2",
        type: "idtag_info_status",
        action: "StartTransaction",
        status: "Invalid",
      }).status,
    ).toBe("failed");
  });

  it("payload_match: passes on a deep-partial subset match, fails on mismatch", () => {
    expect(
      evalOne({
        id: "f1",
        type: "payload_match",
        action: "RemoteStartTransaction",
        direction: "received",
        payload: { idTag: "TAG1" },
      }).status,
    ).toBe("passed");
    expect(
      evalOne({
        id: "f2",
        type: "payload_match",
        action: "RemoteStartTransaction",
        direction: "received",
        payload: { idTag: "WRONG" },
      }).status,
    ).toBe("failed");
  });

  it("payload_match: malformed (missing payload) fails with a detail", () => {
    const r = evalOne({
      id: "f3",
      type: "payload_match",
      action: "RemoteStartTransaction",
      direction: "received",
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/requires 'action' and 'payload'/);
  });

  it("message_order: passes iff the first 'before' match precedes the first 'after' match", () => {
    expect(
      evalOne({
        id: "g1",
        type: "message_order",
        before: { action: "StatusNotification" },
        after: { action: "StartTransaction" },
      }).status,
    ).toBe("passed");
    expect(
      evalOne({
        id: "g2",
        type: "message_order",
        before: { action: "StartTransaction" },
        after: { action: "BootNotification" },
      }).status,
    ).toBe("failed");
  });

  it("message_order: malformed (missing before/after) fails with a detail", () => {
    const r = evalOne({ id: "g3", type: "message_order" });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/requires 'before' and 'after'/);
  });

  it("message_after: passes iff an 'after' match occurs strictly after the LAST 'before' match", () => {
    expect(
      evalOne({
        id: "h1",
        type: "message_after",
        before: { action: "RemoteStartTransaction", direction: "received" },
        after: { action: "StartTransaction" },
      }).status,
    ).toBe("passed");
    // BootNotification (index 0) is before RemoteStartTransaction (index 3),
    // so it can never satisfy "after".
    expect(
      evalOne({
        id: "h2",
        type: "message_after",
        before: { action: "RemoteStartTransaction", direction: "received" },
        after: { action: "BootNotification" },
      }).status,
    ).toBe("failed");
  });

  it("state_transition: passes iff a sent StatusNotification with the target status exists", () => {
    expect(
      evalOne({ id: "i1", type: "state_transition", targetStatus: "Charging" })
        .status,
    ).toBe("passed");
    expect(
      evalOne({ id: "i2", type: "state_transition", targetStatus: "Faulted" })
        .status,
    ).toBe("failed");
  });

  it("no_unexpected: passes iff none of the listed actions were sent", () => {
    expect(
      evalOne({
        id: "j1",
        type: "no_unexpected",
        actions: ["Reset", "UpdateFirmware"],
      }).status,
    ).toBe("passed");
    const failing = evalOne({
      id: "j2",
      type: "no_unexpected",
      actions: ["StatusNotification", "Reset"],
    });
    expect(failing.status).toBe("failed");
    expect(failing.detail).toMatch(/StatusNotification/);
  });

  it("no_unexpected: malformed (empty actions) fails with a detail", () => {
    const r = evalOne({ id: "j3", type: "no_unexpected", actions: [] });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/non-empty 'actions'/);
  });

  it("evaluates every spec, one result per spec, in declaration order", () => {
    const specs: AssertionSpec[] = [
      { id: "k1", type: "ocpp_sent", action: "BootNotification" },
      { id: "k2", type: "state_transition", targetStatus: "Charging" },
      { id: "k3", type: "ocpp_sent", action: "NeverSent" },
    ];
    const results = evaluateAssertions(specs, buildTranscript());
    expect(results.map((r) => r.id)).toEqual(["k1", "k2", "k3"]);
    expect(results.map((r) => r.status)).toEqual([
      "passed",
      "passed",
      "failed",
    ]);
  });

  it("uses spec.description when provided instead of the default", () => {
    const r = evalOne({
      id: "l1",
      type: "ocpp_sent",
      action: "BootNotification",
      description: "boot happened",
    });
    expect(r.description).toBe("boot happened");
  });

  it("propagates severity: spec without severity defaults to 'failure'", () => {
    const r = evalOne({
      id: "m1",
      type: "ocpp_sent",
      action: "BootNotification",
    });
    expect(r.severity).toBe("failure");
  });

  it("propagates severity: spec with severity='warning' yields result severity='warning'", () => {
    const r = evalOne({
      id: "m2",
      type: "ocpp_sent",
      action: "BootNotification",
      severity: "warning",
    });
    expect(r.severity).toBe("warning");
  });

  it("propagates severity: on failed assertion with warning severity", () => {
    const r = evalOne({
      id: "m3",
      type: "ocpp_sent",
      action: "NeverSent",
      severity: "warning",
    });
    expect(r.status).toBe("failed");
    expect(r.severity).toBe("warning");
  });
});

describe("connector scope", () => {
  // Connector 2 reports Charging, connector 1 only Available; connector 0 is
  // the station.
  const frames: Frame[] = [
    call("sent", "z0", "StatusNotification", {
      connectorId: 0,
      status: "Available",
    }),
    call("sent", "z1", "StatusNotification", {
      connectorId: 1,
      status: "Available",
    }),
    call("sent", "z2", "StatusNotification", {
      connectorId: 2,
      status: "Charging",
    }),
    call("received", "u2", "UnlockConnector", { connectorId: 2 }),
    call("sent", "e1", "StatusNotification", {
      evseId: 1,
      connectorId: 1,
      connectorStatus: "Occupied",
    }),
  ];
  const scoped = (spec: Partial<AssertionSpec>): AssertionResult =>
    evalOne({ id: "c", type: "state_transition", ...spec }, frames);

  it("state_transition without a connector stays station-wide", () => {
    expect(scoped({ targetStatus: "Charging" }).status).toBe("passed");
  });

  it("state_transition with connectorId ignores other connectors", () => {
    const r = scoped({ targetStatus: "Charging", connectorId: 1 });
    expect(r.status).toBe("failed");
    expect(r.detail).toContain("on connector 1");
    expect(scoped({ targetStatus: "Charging", connectorId: 2 }).status).toBe(
      "passed",
    );
  });

  it("state_transition with evseId reads the 2.x evseId", () => {
    expect(scoped({ targetStatus: "Occupied", evseId: 1 }).status).toBe(
      "passed",
    );
    expect(scoped({ targetStatus: "Occupied", evseId: 2 }).status).toBe(
      "failed",
    );
  });

  it("ocpp_received and ocpp_absent honour the scope", () => {
    const unlock = {
      action: "UnlockConnector",
      direction: "received",
    } as const;
    expect(
      scoped({ type: "ocpp_received", ...unlock, connectorId: 1 }).status,
    ).toBe("failed");
    expect(
      scoped({ type: "ocpp_absent", ...unlock, connectorId: 1 }).status,
    ).toBe("passed");
    expect(
      scoped({ type: "ocpp_absent", ...unlock, connectorId: 2 }).status,
    ).toBe("failed");
  });

  it("a type that cannot be scoped fails instead of ignoring the scope", () => {
    const r = scoped({
      type: "payload_match",
      action: "StatusNotification",
      payload: {},
      connectorId: 1,
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/only supported by/);
  });

  it("a malformed connectorId fails", () => {
    const r = scoped({
      targetStatus: "Charging",
      connectorId: "1" as unknown as number,
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/non-negative integer/);
  });

  it("occurrence counts the CALLs within the scope", () => {
    const sn = { type: "ocpp_sent", action: "StatusNotification" } as const;
    expect(scoped({ ...sn, connectorId: 2, occurrence: 0 }).status).toBe(
      "passed",
    );
    const second = scoped({ ...sn, connectorId: 2, occurrence: 1 });
    expect(second.status).toBe("failed");
    expect(second.detail).toContain("(occurrence 1) on connector 2");
  });
});

describe("fields the presence types used to ignore", () => {
  it("ocpp_sent and ocpp_received honour a numeric occurrence", () => {
    // buildTranscript() sends two StatusNotifications and receives one
    // RemoteStartTransaction.
    const sn = { type: "ocpp_sent", action: "StatusNotification" } as const;
    expect(evalOne({ id: "o1", ...sn, occurrence: 1 }).status).toBe("passed");
    const third = evalOne({ id: "o2", ...sn, occurrence: 2 });
    expect(third.status).toBe("failed");
    expect(third.detail).toContain("(occurrence 2)");
    expect(
      evalOne({
        id: "o3",
        type: "ocpp_received",
        action: "RemoteStartTransaction",
        occurrence: 1,
      }).status,
    ).toBe("failed");
  });

  it("payload on a presence type fails instead of being ignored", () => {
    for (const type of ["ocpp_sent", "ocpp_received", "ocpp_absent"] as const) {
      const r = evalOne({
        id: `p-${type}`,
        type,
        action: "StatusNotification",
        payload: { status: "Faulted" },
      });
      expect(r.status).toBe("failed");
      expect(r.detail).toBe(
        `'payload' is only supported by payload_match, not ${type}`,
      );
    }
  });

  it("occurrence on ocpp_absent fails instead of being ignored", () => {
    const r = evalOne({
      id: "a-occ",
      type: "ocpp_absent",
      action: "Heartbeat",
      occurrence: 1,
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toMatch(/not ocpp_absent/);
  });
});

// #240: each result points at the transcript frames (capture-order `seq`) it
// matched, so a failed assertion links to the relevant messages. Indices below
// follow buildTranscript()'s documented order (0=BootNotification sent, ...,
// 8=MeterValues sent).
describe("frameRefs (#240)", () => {
  it("ocpp_sent pass references the matched sent frame", () => {
    const r = evalOne({
      id: "a",
      type: "ocpp_sent",
      action: "BootNotification",
    });
    expect(r.status).toBe("passed");
    expect(r.frameRefs).toEqual([0]);
  });

  it("ocpp_received pass references the received frame", () => {
    const r = evalOne({
      id: "b",
      type: "ocpp_received",
      action: "RemoteStartTransaction",
    });
    expect(r.frameRefs).toEqual([3]);
  });

  it("a 'never sent' miss carries no frameRefs", () => {
    const r = evalOne({ id: "c", type: "ocpp_sent", action: "Reset" });
    expect(r.status).toBe("failed");
    expect(r.frameRefs).toBeUndefined();
  });

  it("ocpp_absent failure references the offending frame", () => {
    const r = evalOne({
      id: "d",
      type: "ocpp_absent",
      action: "StatusNotification",
    });
    expect(r.status).toBe("failed");
    expect(r.frameRefs).toEqual([2]);
  });

  it("response_status references both the call and its response", () => {
    const r = evalOne({
      id: "e",
      type: "response_status",
      action: "RemoteStartTransaction",
      status: "Accepted",
    });
    expect(r.status).toBe("passed");
    expect(r.frameRefs).toEqual([3, 4]);
  });

  it("message_order references the before and after frames", () => {
    const r = evalOne({
      id: "f",
      type: "message_order",
      before: { action: "StatusNotification" },
      after: { action: "StartTransaction" },
    });
    expect(r.status).toBe("passed");
    expect(r.frameRefs).toEqual([2, 6]);
  });

  it("no_unexpected failure references EVERY unexpected frame, incl. repeats", () => {
    // buildTranscript sends StatusNotification twice (seq 2 and 5).
    const r = evalOne({
      id: "g",
      type: "no_unexpected",
      actions: ["Reset", "StatusNotification"],
    });
    expect(r.status).toBe("failed");
    expect(r.frameRefs).toEqual([2, 5]);
  });
});

describe("computeVerdictSummary", () => {
  const makePassed = (
    severity: AssertionSeverity = "failure",
  ): AssertionResult => ({
    id: "p",
    type: "ocpp_sent",
    status: "passed",
    description: "p",
    severity,
  });

  const makeFailed = (
    severity: AssertionSeverity = "failure",
  ): AssertionResult => ({
    id: "f",
    type: "ocpp_sent",
    status: "failed",
    description: "f",
    severity,
  });

  const makeSkipped = (
    severity: AssertionSeverity = "failure",
  ): AssertionResult => ({
    id: "s",
    type: "ocpp_sent",
    status: "skipped",
    description: "s",
    severity,
  });

  const makeBlocked = (
    severity: AssertionSeverity = "failure",
  ): AssertionResult => ({
    id: "b",
    type: "ocpp_sent",
    status: "blocked",
    description: "b",
    severity,
  });

  it("non-strict: one failed warning-severity + one passed failure-severity → verdict PASS, conformanceVerdict PASS, compatibilityVerdict WARNING", () => {
    const results = [makePassed("failure"), makeFailed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.verdict).toBe("PASS");
    expect(summary.conformanceVerdict).toBe("PASS");
    expect(summary.compatibilityVerdict).toBe("WARNING");
    expect(summary.strict).toBe(false);
  });

  it("strict: same inputs with strict true → verdict FAIL, compatibilityVerdict FAIL, conformanceVerdict PASS", () => {
    const results = [makePassed("failure"), makeFailed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: true,
    });
    expect(summary.verdict).toBe("FAIL");
    expect(summary.conformanceVerdict).toBe("PASS");
    expect(summary.compatibilityVerdict).toBe("FAIL");
    expect(summary.strict).toBe(true);
  });

  it("only warning-severity assertions, all passed, non-strict → verdict PASS, conformanceVerdict SKIPPED, compatibilityVerdict PASS", () => {
    const results = [makePassed("warning"), makePassed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.verdict).toBe("PASS");
    expect(summary.conformanceVerdict).toBe("SKIPPED");
    expect(summary.compatibilityVerdict).toBe("PASS");
  });

  it("no warning-severity assertions → compatibilityVerdict SKIPPED; conformance failure still → verdict FAIL", () => {
    const results = [makeFailed("failure"), makePassed("failure")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.verdict).toBe("FAIL");
    expect(summary.conformanceVerdict).toBe("FAIL");
    expect(summary.compatibilityVerdict).toBe("SKIPPED");
  });

  it("blocked/executionState error → verdict BLOCKED regardless of severities", () => {
    const results = [makePassed("warning"), makeFailed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "error",
      strict: false,
    });
    expect(summary.verdict).toBe("BLOCKED");
  });

  it("blocked option true → verdict BLOCKED regardless of severities", () => {
    const results = [makePassed("warning"), makeFailed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      blocked: true,
      strict: false,
    });
    expect(summary.verdict).toBe("BLOCKED");
  });

  it("all results skipped → all verdicts SKIPPED", () => {
    const results = [makeSkipped("failure"), makeSkipped("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.verdict).toBe("SKIPPED");
    expect(summary.conformanceVerdict).toBe("SKIPPED");
    expect(summary.compatibilityVerdict).toBe("SKIPPED");
  });

  it("empty results → all verdicts SKIPPED", () => {
    const results: AssertionResult[] = [];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.verdict).toBe("SKIPPED");
    expect(summary.conformanceVerdict).toBe("SKIPPED");
    expect(summary.compatibilityVerdict).toBe("SKIPPED");
  });

  it("conformance FAIL with all-passed compatibility, non-strict → verdict FAIL", () => {
    const results = [makeFailed("failure"), makePassed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.verdict).toBe("FAIL");
    expect(summary.conformanceVerdict).toBe("FAIL");
    expect(summary.compatibilityVerdict).toBe("PASS");
  });

  it("compatibility axis with only skipped/blocked results → compatibilityVerdict SKIPPED", () => {
    const results = [
      makeSkipped("warning"),
      makeBlocked("warning"),
      makePassed("failure"),
    ];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.compatibilityVerdict).toBe("SKIPPED");
    expect(summary.verdict).toBe("PASS");
  });

  it("conformance axis with only skipped/blocked results → conformanceVerdict SKIPPED", () => {
    const results = [
      makeSkipped("failure"),
      makeBlocked("failure"),
      makePassed("warning"),
    ];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      strict: false,
    });
    expect(summary.conformanceVerdict).toBe("SKIPPED");
    expect(summary.compatibilityVerdict).toBe("PASS");
    expect(summary.verdict).toBe("PASS");
  });

  it("assertion-less errored run → verdict SKIPPED (legacy priority: SKIPPED outranks BLOCKED)", () => {
    const summary = computeVerdictSummary([], {
      executionState: "error",
      strict: false,
    });
    expect(summary.verdict).toBe("SKIPPED");
    expect(summary.conformanceVerdict).toBe("SKIPPED");
    expect(summary.compatibilityVerdict).toBe("SKIPPED");
  });

  it("blocked run still reports per-axis outcomes: conformance BLOCKED, compatibility from results", () => {
    const results = [makePassed("failure"), makeFailed("warning")];
    const summary = computeVerdictSummary(results, {
      executionState: "completed",
      blocked: true,
      strict: false,
    });
    expect(summary.verdict).toBe("BLOCKED");
    expect(summary.conformanceVerdict).toBe("BLOCKED");
    expect(summary.compatibilityVerdict).toBe("WARNING");
  });
});

describe("computeVerdict", () => {
  const passed: AssertionResult = {
    id: "p",
    type: "ocpp_sent",
    status: "passed",
    description: "p",
    severity: "failure",
  };
  const failed: AssertionResult = {
    id: "f",
    type: "ocpp_sent",
    status: "failed",
    description: "f",
    severity: "failure",
  };
  const skipped: AssertionResult = {
    id: "s",
    type: "ocpp_sent",
    status: "skipped",
    description: "s",
    severity: "failure",
  };

  it("SKIPPED when there are no results", () => {
    expect(computeVerdict([], { executionState: "completed" })).toBe("SKIPPED");
  });

  it("SKIPPED when every result is skipped", () => {
    expect(
      computeVerdict([skipped, skipped], { executionState: "completed" }),
    ).toBe("SKIPPED");
  });

  it("PASS when every result passed", () => {
    expect(
      computeVerdict([passed, passed], { executionState: "completed" }),
    ).toBe("PASS");
  });

  it("FAIL when at least one result failed", () => {
    expect(
      computeVerdict([passed, failed], { executionState: "completed" }),
    ).toBe("FAIL");
  });

  it("BLOCKED on an errored execution, outranking a failure", () => {
    expect(computeVerdict([passed, failed], { executionState: "error" })).toBe(
      "BLOCKED",
    );
  });

  it("BLOCKED when opts.blocked is true, even with otherwise-passing results", () => {
    expect(
      computeVerdict([passed, passed], {
        executionState: "completed",
        blocked: true,
      }),
    ).toBe("BLOCKED");
  });

  it("legacy behavior unchanged: computeVerdict with warning-severity failed assertion still → FAIL", () => {
    const warningFailed: AssertionResult = {
      id: "w",
      type: "ocpp_sent",
      status: "failed",
      description: "w",
      severity: "warning",
    };
    // Old behavior: any failed assertion → FAIL; computeVerdict should use strict semantics
    expect(
      computeVerdict([passed, warningFailed], { executionState: "completed" }),
    ).toBe("FAIL");
  });
});
