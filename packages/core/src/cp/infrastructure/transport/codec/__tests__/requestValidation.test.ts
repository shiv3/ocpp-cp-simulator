import { describe, expect, it } from "vitest";
import {
  hasPayloadSchema,
  payloadViolation,
} from "@ocpp-cp-simulator/ocpp/validate";
import { validateRequest } from "../requestValidation";

// An inherited name of the action catalog is no action: it has no schema and
// must not throw (#1780 review).
describe("request validation of a name the action catalog inherits", () => {
  for (const action of ["constructor", "toString", "__proto__"]) {
    it(`${action} has no schema and throws nothing`, () => {
      expect(hasPayloadSchema("1.6", action, "request")).toBe(false);
      expect(payloadViolation("1.6", action, "request", {})).toBeNull();
      expect(validateRequest("2.0.1", action, {})).toEqual({
        valid: false,
        errors: [`No v201 request validator for action "${action}"`],
      });
    });
  }

  it("a SEND action keeps its schema", () => {
    expect(
      hasPayloadSchema("2.1", "NotifyPeriodicEventStream", "request"),
    ).toBe(true);
  });
});

describe("request validation of a payload with undefined members", () => {
  const status = { connectorId: 1, errorCode: "NoError", status: "Available" };

  it("judges it as the frame carries it: without them", () => {
    const payload = { ...status, info: undefined, vendorId: undefined };
    expect(validateRequest("1.6", "StatusNotification", payload)).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("tells only what is wrong with the rest", () => {
    const payload = { ...status, info: undefined, errorCode: undefined };
    const written = { connectorId: 1, status: "Available" };
    const verdict = validateRequest("1.6", "StatusNotification", payload);
    expect(verdict).toEqual({
      valid: false,
      errors: ["must have required property 'errorCode'"],
    });
    expect(verdict).toEqual(
      validateRequest("1.6", "StatusNotification", written),
    );
  });

  it("does not mind one inside the free data of a 2.x DataTransfer", () => {
    expect(
      validateRequest("2.0.1", "DataTransfer", {
        vendorId: "v",
        data: { a: undefined },
      }).valid,
    ).toBe(true);
  });
});
