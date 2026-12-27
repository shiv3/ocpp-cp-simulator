import { describe, expect, it } from "vitest";

import {
  cannedResponse,
  cannedResponses16,
  responseProblems,
  responseSchemaVersion,
} from "../responseValidation";

describe("responseSchemaVersion", () => {
  it("maps the station's OCPP version to its schema version", () => {
    expect(responseSchemaVersion("OCPP-1.6J")).toBe("1.6");
    expect(responseSchemaVersion("OCPP-2.0.1")).toBe("2.0.1");
    expect(responseSchemaVersion("OCPP-2.1")).toBe("2.1");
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
