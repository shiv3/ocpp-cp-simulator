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
