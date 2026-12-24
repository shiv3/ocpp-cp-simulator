import { describe, expect, it } from "vitest";

import { ocppSchemaValidator } from "@ocpp-cp-simulator/ocpp-rpc/index";

describe("ocppSchemaValidator", () => {
  const v16 = ocppSchemaValidator("1.6");
  const v201 = ocppSchemaValidator("2.0.1");

  it("accepts a valid request and a valid response", () => {
    expect(
      v16({
        direction: "request",
        action: "Authorize",
        payload: { idTag: "T" },
      }),
    ).toBeNull();
    expect(
      v16({
        direction: "response",
        action: "Authorize",
        payload: { idTagInfo: { status: "Accepted" } },
      }),
    ).toBeNull();
  });

  it("lets an action without a schema through (the missing handler answers it)", () => {
    expect(
      v16({ direction: "request", action: "NoSuchAction", payload: 5 }),
    ).toBeNull();
    expect(
      v201({ direction: "response", action: "NoSuchAction", payload: {} }),
    ).toBeNull();
  });

  it("a missing required property is an occurrence violation naming the action and direction", () => {
    const violation = v16({
      direction: "request",
      action: "Authorize",
      payload: {},
    });
    expect(violation?.kind).toBe("occurrence");
    expect(violation?.description).toMatch(/^Invalid Authorize request: /);
  });

  it("a wrong JSON type is a type violation", () => {
    expect(
      v16({
        direction: "request",
        action: "Authorize",
        payload: { idTag: 5 },
      })?.kind,
    ).toBe("type");
  });

  it("a value outside the allowed set is a property violation, on a response too", () => {
    const violation = v16({
      direction: "response",
      action: "Authorize",
      payload: { idTagInfo: { status: "Maybe" } },
    });
    expect(violation?.kind).toBe("property");
    expect(violation?.description).toMatch(/^Invalid Authorize response: /);
  });

  it("a payload that is not an object is a format violation", () => {
    expect(
      v16({ direction: "request", action: "Authorize", payload: "text" })?.kind,
    ).toBe("format");
  });

  it("an unexpected extra property is a format violation", () => {
    expect(
      v16({
        direction: "request",
        action: "Authorize",
        payload: { idTag: "T", extra: 1 },
      })?.kind,
    ).toBe("format");
  });

  it("the description is at most 255 characters (2.x ErrorDescription is string[255])", () => {
    const violation = v201({
      direction: "request",
      action: "BootNotification",
      payload: { chargingStation: { model: "x".repeat(5000) }, reason: "?" },
    });
    expect(violation).not.toBeNull();
    expect(violation?.description.length).toBeLessThanOrEqual(255);
  });

  it("uses the schema set of the version it was built for", () => {
    // The same payload is valid for 1.6 and invalid for 2.0.1 (idToken required).
    const authorize = {
      direction: "request" as const,
      action: "Authorize",
      payload: { idTag: "T" },
    };
    expect(v16(authorize)).toBeNull();
    expect(v201(authorize)).not.toBeNull();
  });
});
