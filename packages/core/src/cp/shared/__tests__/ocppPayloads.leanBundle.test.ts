import { describe, expect, it, vi } from "vitest";

// The lean k6 bundle (packages/k6-host/bundle/buildEngine.ts) replaces the
// SDK's 2.x schema sets with empty ones. Do the same here, and hand the module
// a validator that accepts everything, so that only the guard's own schema
// check can refuse.
vi.mock("@open-ocpp-stack/ocpp-ts/validation/v201", () => ({
  schemas: Object.freeze({
    version: "2.0.1",
    request: {},
    response: {},
    send: {},
  }),
}));
vi.mock("@open-ocpp-stack/ocpp-ts/validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@open-ocpp-stack/ocpp-ts/validation")
    >();
  return {
    ...actual,
    createValidator: () => ({
      validate: () => ({ ok: true, value: undefined }),
      safeParse: () => ({ ok: true, value: undefined }),
      parse: (_action: string, _kind: string, payload: unknown) => payload,
    }),
  };
});

const { hasPayloadSchema, payloadGuard, requestGuards } =
  await import("../ocppPayloads");

describe("payload guards without a bundled schema (lean k6 bundle)", () => {
  it("narrows nothing when the payload has no schema, whatever the validator says", () => {
    expect(hasPayloadSchema("2.0.1", "Authorize", "request")).toBe(false);
    const authorize = payloadGuard("2.0.1", "Authorize", "request");
    expect(authorize({ idToken: { idToken: "A", type: "ISO14443" } })).toBe(
      false,
    );
    expect(authorize("anything")).toBe(false);
  });

  it("leaves the actions without a schema out of requestGuards", () => {
    expect(Object.keys(requestGuards("2.0.1"))).toEqual([]);
  });

  it("still guards a version whose schemas are bundled", () => {
    // The permissive validator above accepts it: the guard ran it, because
    // the 1.6 schema is there.
    expect(payloadGuard("1.6", "Heartbeat", "request")({})).toBe(true);
  });
});
