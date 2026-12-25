import { describe, expect, it } from "vitest";
import { validateScenarioSchema } from "../scenarioSchemaValidator";

// Schema 1.14: the assertions that read more than frames validate,
// and the schema flags what it can express of a malformed one.

const scenario = (assertion: Record<string, unknown>) => ({
  schemaVersion: "1.14",
  id: "s",
  name: "s",
  targetType: "connector",
  targetId: 1,
  nodes: [
    {
      id: "start",
      type: "start",
      position: { x: 0, y: 0 },
      data: { label: "Start" },
    },
  ],
  edges: [],
  assertions: [{ id: "a", ...assertion }],
});

const errorsOf = (assertion: Record<string, unknown>) =>
  validateScenarioSchema(scenario(assertion)).errors;
const validity = (assertion: Record<string, unknown>) =>
  validateScenarioSchema(scenario(assertion)).valid;

describe("schema 1.14 message_interval", () => {
  it.each([
    { action: "MeterValues", maxMs: 11000 },
    { action: "MeterValues", minMs: 9000, maxMs: 11000, minCount: 5 },
    {
      action: "TransactionEvent",
      payload: { eventType: "Updated" },
      minMs: 0,
      direction: "sent",
    },
  ])("accepts %j", (extra) => {
    expect(errorsOf({ type: "message_interval", ...extra })).toEqual([]);
  });

  it.each([
    { maxMs: 11000 },
    { action: "MeterValues" },
    { action: "MeterValues", minMs: -1 },
    { action: "MeterValues", maxMs: 1, minCount: 1 },
    { action: "MeterValues", maxMs: 1, minCount: 2.5 },
  ])("flags %j", (extra) => {
    expect(validity({ type: "message_interval", ...extra })).toBe(false);
  });
});

describe("schema 1.14 recovery_time", () => {
  it.each([
    { event: "reconnected", action: "BootNotification", maxMs: 5000 },
    {
      event: "power_restored",
      action: "StatusNotification",
      minMs: 0,
      maxMs: 5000,
      occurrence: 1,
    },
  ])("accepts %j", (extra) => {
    expect(errorsOf({ type: "recovery_time", ...extra })).toEqual([]);
  });

  it.each([
    { action: "BootNotification", maxMs: 5000 },
    { event: "reconnected", maxMs: 5000 },
    { event: "reconnected", action: "BootNotification" },
    { event: "boot", action: "BootNotification", maxMs: 5000 },
  ])("flags %j", (extra) => {
    expect(validity({ type: "recovery_time", ...extra })).toBe(false);
  });
});

describe("schema 1.14 station_state", () => {
  it.each([
    { quantity: "acceptedW", max: 7000 },
    { quantity: "status", equals: "Charging" },
    { quantity: "scheduleLimitW", equals: null },
    {
      quantity: "acceptedW",
      equals: 3000,
      tolerance: { pct: 2 },
      anchor: { action: "SetChargingProfile", direction: "received" },
      window: "reaches",
      durationMs: 2000,
    },
    {
      quantity: "soc",
      min: 20,
      max: 80,
      anchor: { event: "power_restored", occurrence: 0 },
      afterMs: 1000,
      window: "holds",
      durationMs: 60000,
    },
  ])("accepts %j", (extra) => {
    expect(errorsOf({ type: "station_state", ...extra })).toEqual([]);
  });

  it.each([
    { max: 7000 },
    { quantity: "acceptedW" },
    { quantity: "voltage", max: 1 },
    { quantity: "acceptedW", max: 1, window: "holds" },
    { quantity: "acceptedW", max: 1, window: "always", durationMs: 1 },
    { quantity: "acceptedW", equals: 1, tolerance: {} },
    { quantity: "acceptedW", equals: 1, tolerance: { abs: -1 } },
    { quantity: "acceptedW", max: 1, afterMs: -5 },
    { quantity: "acceptedW", max: 1, anchor: {} },
    {
      quantity: "acceptedW",
      max: 1,
      anchor: { action: "SetChargingProfile", event: "connected" },
    },
    { quantity: "acceptedW", max: 1, anchor: { event: "boot" } },
  ])("flags %j", (extra) => {
    expect(validity({ type: "station_state", ...extra })).toBe(false);
  });
});
