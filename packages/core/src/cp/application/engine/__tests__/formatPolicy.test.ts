import { describe, expect, it } from "vitest";
import { actionValidatorV16 } from "@ocpp-cp-simulator/ocpp/v16/validators";
import { actionValidatorV201 } from "@ocpp-cp-simulator/ocpp/v201/validators";
import { actionValidatorV21 } from "@ocpp-cp-simulator/ocpp/v21/validators";
import {
  inboundV16Violation,
  outgoingV16Warning,
} from "../../../infrastructure/transport/codec/validateV16";
import { inboundV2xViolation } from "../../../infrastructure/transport/codec/validateV2x";
import { outgoingV201Warning } from "../../../infrastructure/transport/codec/validateV201";
import type { Frame } from "../../verification/ocpp";
import { validateCsmsResponses } from "../../verification/csmsResponseValidation";
import { responseProblems } from "../responseValidation";

/**
 * Review of #1780 (after #1817): which checks read the `date-time` and `uri`
 * formats. The station enforces and diagnoses with them: an inbound CALL on
 * every version (its admission to the handler and its error code), a CSMS
 * reply. It leaves them unchecked (#476) where a malformed date may be a
 * deliberate negative test, as before the SDK validators: the warning on a
 * request it sends, the response a behavior builds.
 */
const NOT_A_DATE = "not-a-date";
const NOT_A_URI = "not a uri";

describe("formats are checked where the station enforces or diagnoses", () => {
  it("refuses a 1.6 inbound CALL with a malformed date or URI", () => {
    expect(
      inboundV16Violation("ReserveNow", {
        connectorId: 1,
        expiryDate: NOT_A_DATE,
        idTag: "TAG",
        reservationId: 1,
      })?.errorCode,
    ).toBe("TypeConstraintViolation");
    expect(
      inboundV16Violation("GetDiagnostics", { location: NOT_A_URI })?.errorCode,
    ).toBe("TypeConstraintViolation");
  });

  it.each(["OCPP-2.0.1", "OCPP-2.1"])(
    "codes a %s inbound CALL with a malformed date as a type violation",
    (version) => {
      const violation = inboundV2xViolation(
        "ReserveNow",
        {
          id: 1,
          expiryDateTime: NOT_A_DATE,
          idToken: { idToken: "T", type: "Central" },
        },
        version,
      );
      expect(violation.errorCode).toBe("TypeConstraintViolation");
      expect(violation.description).toContain("/expiryDateTime");
    },
  );

  it("keeps a CALL with a malformed date or URI from its handler", () => {
    expect(
      actionValidatorV16.ReserveNow!({
        connectorId: 1,
        expiryDate: NOT_A_DATE,
        idTag: "TAG",
        reservationId: 1,
      }),
    ).toBe(false);
    expect(actionValidatorV16.GetDiagnostics!({ location: NOT_A_URI })).toBe(
      false,
    );
    for (const guard of [actionValidatorV201, actionValidatorV21]) {
      expect(
        guard.ReserveNow!({
          id: 1,
          expiryDateTime: NOT_A_DATE,
          idToken: { idToken: "T", type: "Central" },
        }),
      ).toBe(false);
    }
  });

  it("flags a CSMS reply with a malformed date", () => {
    const frames: Frame[] = [
      {
        kind: "call",
        direction: "sent",
        uniqueId: "1",
        action: "Heartbeat",
        payload: {},
        timestamp: "t",
        raw: "",
      } as Frame,
      {
        kind: "callresult",
        direction: "received",
        uniqueId: "1",
        payload: { currentTime: NOT_A_DATE },
        timestamp: "t",
        raw: "",
      } as Frame,
    ];
    for (const version of ["OCPP-1.6J", "OCPP-2.0.1", "OCPP-2.1"]) {
      const report = validateCsmsResponses(frames, version)!;
      expect(report.violations).toHaveLength(1);
      expect(report.violations[0]!.issues[0]).toContain("/currentTime");
    }
  });
});

describe("formats are not checked where the station tolerates", () => {
  it("does not warn on a request the station sends with a malformed date", () => {
    expect(
      outgoingV16Warning("StatusNotification", {
        connectorId: 1,
        errorCode: "NoError",
        status: "Available",
        timestamp: NOT_A_DATE,
      }),
    ).toBeNull();
    expect(outgoingV201Warning("Heartbeat", { extra: NOT_A_DATE })).toContain(
      "must NOT have additional properties",
    );
  });

  it("does not flag a behavior's response with a malformed date", () => {
    expect(
      responseProblems("Heartbeat", "OCPP-2.0.1", { currentTime: NOT_A_DATE }),
    ).toEqual([]);
    expect(
      responseProblems("Heartbeat", "OCPP-2.0.1", { currentTime: 1 }),
    ).not.toEqual([]);
  });
});
