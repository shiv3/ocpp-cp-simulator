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
