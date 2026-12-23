import { describe, expect, it } from "vitest";

import {
  cannedResponse,
  cannedResponses16,
  responseProblems,
  responseSchema,
} from "../responseValidation";

describe("responseSchema", () => {
  it("picks the schema table by protocol version and lower-cases the action's first letter", () => {
    expect(responseSchema("Reset", "OCPP-1.6J")).toBeDefined();
    expect(responseSchema("Reset", "OCPP-2.0.1")).toBeDefined();
    expect(responseSchema("Reset", "OCPP-2.1")).toBeDefined();
    expect(responseSchema("Reset", "OCPP-1.6J")).not.toBe(
      responseSchema("Reset", "OCPP-2.0.1"),
    );
  });

  it("is undefined for an action with no bundled response schema", () => {
    expect(responseSchema("NoSuchAction", "OCPP-1.6J")).toBeUndefined();
  });
});

describe("responseProblems", () => {
  it("accepts a conforming response and reports a non-conforming one", () => {
    expect(
      responseProblems("Reset", "OCPP-1.6J", { status: "Accepted" }),
    ).toEqual([]);
    expect(
      responseProblems("Reset", "OCPP-1.6J", { status: "Maybe" }),
    ).not.toEqual([]);
    expect(responseProblems("Reset", "OCPP-1.6J", {})).not.toEqual([]);
  });

  it("finds nothing to check against for an action without a schema", () => {
    expect(
      responseProblems("NoSuchAction", "OCPP-1.6J", { anything: 1 }),
    ).toEqual([]);
  });
});

describe("cannedResponse", () => {
  it("answers { status } when the response takes it", () => {
    expect(cannedResponse("Reset", "OCPP-1.6J", "accepted")).toEqual({
      status: "Accepted",
    });
    expect(cannedResponse("Reset", "OCPP-1.6J", "rejected")).toEqual({
      status: "Rejected",
    });
  });

  it("accepts with an empty response where the response has no fields (1.6 UpdateFirmware.conf)", () => {
    expect(cannedResponse("UpdateFirmware", "OCPP-1.6J", "accepted")).toEqual(
      {},
    );
  });

  it("throws for a rejection the response cannot express", () => {
    expect(() =>
      cannedResponse("UpdateFirmware", "OCPP-1.6J", "rejected"),
    ).toThrow(/no Rejected answer/);
  });

  it("throws for an action with no response schema on that version", () => {
    expect(() =>
      cannedResponse("NoSuchAction", "OCPP-1.6J", "accepted"),
    ).toThrow(/no response schema is bundled/);
  });

  it("accepts the 1.6 spelling of an action on a 2.x station", () => {
    // 1.6 RemoteStartTransaction is RequestStartTransaction in 2.0.1.
    expect(
      cannedResponse("RemoteStartTransaction", "OCPP-2.0.1", "accepted"),
    ).toEqual({
      status: "Accepted",
    });
  });

  it("builds answers that validate against their own schema", () => {
    for (const kind of ["accepted", "rejected"] as const) {
      const answer = cannedResponse("ChangeAvailability", "OCPP-1.6J", kind);
      expect(
        responseProblems("ChangeAvailability", "OCPP-1.6J", answer),
      ).toEqual([]);
    }
  });
});

describe("cannedResponses16", () => {
  it("lists every 1.6 action with a canned answer under its capitalised name", () => {
    const all = cannedResponses16();
    expect(all.Reset).toEqual({
      accepted: { status: "Accepted" },
      rejected: { status: "Rejected" },
    });
    expect(all.UpdateFirmware).toEqual({ accepted: {} });
    for (const answers of Object.values(all)) {
      expect(Object.keys(answers).length).toBeGreaterThan(0);
    }
  });
});
