import { describe, expect, it } from "vitest";
import { actionCatalog } from "@open-ocpp-stack/ocpp-ts/model";
import {
  hasPayloadSchema,
  payloadGuard,
  requestGuards,
  type OcppSchemaVersion,
} from "../ocppPayloads";

describe("payloadGuard", () => {
  it("is true for a payload its schema accepts and false otherwise", () => {
    const boot = payloadGuard("1.6", "BootNotification", "response");
    expect(
      boot({
        currentTime: "2026-01-01T00:00:00Z",
        interval: 300,
        status: "Accepted",
      }),
    ).toBe(true);
    expect(boot({ interval: 300, status: "Accepted" })).toBe(false);
    expect(boot(null)).toBe(false);
  });

  it("checks formats, as the generated guards did", () => {
    const boot = payloadGuard("1.6", "BootNotification", "response");
    expect(
      boot({ currentTime: "yesterday", interval: 300, status: "Accepted" }),
    ).toBe(false);
  });

  it("reads a 2.1 SEND payload with its own schema", () => {
    const stream = payloadGuard("2.1", "NotifyPeriodicEventStream", "send");
    expect(
      stream({ id: 1, pending: 0, basetime: "2026-01-01T00:00:00Z", data: [] }),
    ).toBe(false);
    expect(
      stream({
        id: 1,
        pending: 0,
        basetime: "2026-01-01T00:00:00Z",
        data: [{ t: 0, v: "1" }],
      }),
    ).toBe(true);
  });
});

describe("requestGuards", () => {
  it.each(["1.6", "2.0.1", "2.1"] as const)(
    "has a guard for exactly the %s actions with a request schema",
    (version: OcppSchemaVersion) => {
      const expected = Object.keys(actionCatalog[version])
        .filter((action) => hasPayloadSchema(version, action, "request"))
        .sort();
      expect(Object.keys(requestGuards(version))).toEqual(expected);
      expect(expected.length).toBeGreaterThan(20);
    },
  );

  it("guards a SEND action of 2.1 with its send schema, and has none before", () => {
    expect(requestGuards("2.1").NotifyPeriodicEventStream).toBeDefined();
    expect(requestGuards("2.0.1").NotifyPeriodicEventStream).toBeUndefined();
  });

  it("answers as payloadGuard does", () => {
    const guard = requestGuards("2.0.1").Reset!;
    expect(guard({ type: "Immediate" })).toBe(true);
    expect(guard({ type: "Later" })).toBe(false);
  });
});

describe("requestGuards identity", () => {
  it("hands every caller the same guards", () => {
    expect(requestGuards("2.1")).toBe(requestGuards("2.1"));
    expect(requestGuards("2.1").Reset).toBe(requestGuards("2.1").Reset);
  });
});
