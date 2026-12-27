import { describe, expect, it } from "vitest";
import { mapServerEventToChargePointEvent } from "./mapServerEvent";

const map = (event: string, data: unknown, timestamp?: string) =>
  mapServerEventToChargePointEvent({
    event,
    data,
    ...(timestamp === undefined ? {} : { timestamp }),
  } as never);

describe("mapServerEventToChargePointEvent", () => {
  it("connected needs no data, an unknown event is dropped", () => {
    expect(map("connected", undefined)).toEqual({ type: "connected" });
    expect(map("something_new", { a: 1 })).toBeNull();
    expect(map("", {})).toBeNull();
  });

  it("disconnected defaults a missing or mistyped code and reason", () => {
    expect(map("disconnected", { code: 1006, reason: "gone" })).toEqual({
      type: "disconnected",
      code: 1006,
      reason: "gone",
    });
    expect(map("disconnected", { code: "1006", reason: 5 })).toEqual({
      type: "disconnected",
      code: 0,
      reason: "",
    });
    expect(map("disconnected", null)).toEqual({
      type: "disconnected",
      code: 0,
      reason: "",
    });
  });

  it.each([
    [
      "status_change",
      { status: "Available" },
      { type: "status", status: "Available" },
    ],
    ["error", { error: "boom" }, { type: "error", error: "boom" }],
    [
      "connector_status",
      { connectorId: 1, status: "Charging", previousStatus: "Preparing" },
      {
        type: "connector-status",
        connectorId: 1,
        status: "Charging",
        previousStatus: "Preparing",
      },
    ],
    [
      "transaction_started",
      { connectorId: 1, transactionId: 7 },
      { type: "connector-transaction", connectorId: 1, transactionId: 7 },
    ],
    [
      "transaction_stopped",
      { connectorId: 2 },
      { type: "connector-transaction", connectorId: 2, transactionId: null },
    ],
    [
      "meter_value",
      { connectorId: 1, meterValue: 0 },
      { type: "connector-meter", connectorId: 1, meterValue: 0 },
    ],
    [
      "connector_availability",
      { connectorId: 1, availability: "Inoperative" },
      {
        type: "connector-availability",
        connectorId: 1,
        availability: "Inoperative",
      },
    ],
    [
      "connector_mode",
      { connectorId: 1, mode: "auto" },
      { type: "connector-mode", connectorId: 1, mode: "auto" },
    ],
    [
      "connector_auto_reset",
      { connectorId: 1, enabled: false },
      {
        type: "connector-auto-reset-to-available",
        connectorId: 1,
        enabled: false,
      },
    ],
    [
      "connector_removed",
      { connectorId: 3 },
      { type: "connector-removed", connectorId: 3 },
    ],
    [
      "scenario_run_recorded",
      { connectorId: 1, scenarioId: "s", runId: "r" },
      {
        type: "scenario-run-recorded",
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
      },
    ],
  ])("maps %s", (event, data, expected) => {
    expect(map(event, data)).toEqual(expected);
  });

  it.each([
    ["status_change", {}],
    ["status_change", { status: 1 }],
    ["error", { error: 1 }],
    ["connector_status", { connectorId: 1, status: "A" }],
    [
      "connector_status",
      { connectorId: "1", status: "A", previousStatus: "B" },
    ],
    ["transaction_started", { connectorId: 1, transactionId: "7" }],
    ["transaction_started", { connectorId: 1 }],
    ["transaction_stopped", {}],
    ["meter_value", { connectorId: 1, meterValue: "5" }],
    ["connector_availability", { connectorId: 1 }],
    ["connector_mode", { connectorId: 1, mode: 2 }],
    ["connector_auto_reset", { connectorId: 1, enabled: "yes" }],
    ["connector_auto_meter", { connectorId: 1 }],
    ["connector_ev_settings", { connectorId: 1, settings: "x" }],
    ["connector_charging_profiles", { connectorId: 1, profiles: {} }],
    ["scenario_started", { connectorId: 1 }],
    ["scenario_completed", { scenarioId: "s" }],
    ["scenario_error", { connectorId: 1, scenarioId: "s" }],
    ["scenario_node_execute", { connectorId: 1, scenarioId: "s" }],
    ["scenario_run_recorded", { connectorId: 1, scenarioId: "s" }],
    ["connector_removed", {}],
    ["heartbeat", { intervalSeconds: "30" }],
    ["state_history_entry", { entry: "x" }],
    ["timeline_entry", { seq: 1 }],
    ["charging_session", { sessionId: "x" }],
  ])("drops a malformed %s (%j)", (event, data) => {
    expect(map(event, data)).toBeNull();
  });

  it("carries the station's power and, on a simulated clock, its time", () => {
    const timestamp = "2031-02-03T04:05:06.000Z";
    expect(
      mapServerEventToChargePointEvent({
        event: "meter_value",
        data: { connectorId: 1, meterValue: 5, powerW: 11_000 },
        timestamp,
      }),
    ).toEqual({
      type: "connector-meter",
      connectorId: 1,
      meterValue: 5,
      powerW: 11_000,
      at: new Date(timestamp),
    });
    expect(
      mapServerEventToChargePointEvent({
        event: "transaction_stopped",
        data: { connectorId: 1 },
        timestamp,
      }),
    ).toMatchObject({ at: new Date(timestamp) });
  });

  it("an event whose data is not an object is treated as having no data", () => {
    expect(map("status_change", "text")).toBeNull();
    expect(map("meter_value", 5)).toBeNull();
    expect(map("heartbeat", undefined)).toBeNull();
  });

  it("connector_soc keeps a number and turns anything else into null", () => {
    expect(map("connector_soc", { connectorId: 1, soc: 55.5 })).toEqual({
      type: "connector-soc",
      connectorId: 1,
      soc: 55.5,
    });
    expect(map("connector_soc", { connectorId: 1, soc: null })).toMatchObject({
      soc: null,
    });
    expect(map("connector_soc", { connectorId: 1, soc: "55" })).toMatchObject({
      soc: null,
    });
  });

  it("connector_charging_profile carries null for a cleared profile", () => {
    expect(
      map("connector_charging_profile", { connectorId: 1, profile: null }),
    ).toEqual({
      type: "connector-charging-profile",
      connectorId: 1,
      profile: null,
    });
    expect(
      map("connector_charging_profile", { connectorId: 1, profile: { id: 1 } }),
    ).toMatchObject({ profile: { id: 1 } });
  });

  it("scenario events carry runId only when it is a string", () => {
    expect(
      map("scenario_started", { connectorId: 1, scenarioId: "s", runId: "r" }),
    ).toEqual({
      type: "scenario-started",
      connectorId: 1,
      scenarioId: "s",
      runId: "r",
    });
    const withoutRun = map("scenario_completed", {
      connectorId: 1,
      scenarioId: "s",
      runId: 4,
    });
    expect(withoutRun).toEqual({
      type: "scenario-completed",
      connectorId: 1,
      scenarioId: "s",
    });
    expect(withoutRun).not.toHaveProperty("runId");
    expect(
      map("scenario_error", { connectorId: 1, scenarioId: "s", error: "x" }),
    ).toEqual({
      type: "scenario-error",
      connectorId: 1,
      scenarioId: "s",
      error: "x",
    });
    expect(
      map("scenario_node_execute", {
        connectorId: 1,
        scenarioId: "s",
        nodeId: "n",
      }),
    ).toEqual({
      type: "scenario-node-execute",
      connectorId: 1,
      scenarioId: "s",
      nodeId: "n",
    });
  });

  it("scenario_wait_changed accepts only the three kinds", () => {
    for (const kind of ["extend", "retry", "continue"]) {
      expect(
        map("scenario_wait_changed", {
          connectorId: 1,
          scenarioId: "s",
          nodeId: "n",
          kind,
        }),
      ).toMatchObject({ kind });
    }
  });

  it("heartbeat keeps lastSentAt only when it is a string", () => {
    expect(map("heartbeat", { intervalSeconds: 30, lastSentAt: "T" })).toEqual({
      type: "heartbeat",
      intervalSeconds: 30,
      lastSentAt: "T",
    });
    expect(map("heartbeat", { intervalSeconds: 0 })).toEqual({
      type: "heartbeat",
      intervalSeconds: 0,
      lastSentAt: null,
    });
  });

  describe("log", () => {
    it("uses the event timestamp and the entry's level, type and message", () => {
      const out = map(
        "log",
        { level: 3, type: "OCPP", message: "hello" },
        "2026-12-24T00:00:00.000Z",
      ) as { type: string; entry: Record<string, unknown> };
      expect(out.type).toBe("log");
      expect(out.entry.message).toBe("hello");
      expect(out.entry.level).toBe(3);
      expect(out.entry.type).toBe("OCPP");
      expect((out.entry.timestamp as Date).toISOString()).toBe(
        "2026-12-24T00:00:00.000Z",
      );
    });
    it("defaults level, type and message and stamps the arrival time when there is no timestamp", () => {
      const before = Date.now();
      const out = map("log", {}) as unknown as {
        entry: Record<string, unknown>;
      };
      expect(out.entry.message).toBe("");
      expect(out.entry.level).toBeDefined();
      expect(out.entry.type).toBeDefined();
      expect((out.entry.timestamp as Date).getTime()).toBeGreaterThanOrEqual(
        before,
      );
    });
  });

  describe("state_history_entry", () => {
    it("turns the timestamp text into a Date and keeps the other fields", () => {
      const out = map("state_history_entry", {
        entry: { timestamp: "2026-12-24T00:00:00.000Z", state: "x" },
      }) as unknown as { entry: { timestamp: Date; state: string } };
      expect(out.entry.timestamp).toBeInstanceOf(Date);
      expect(out.entry.timestamp.toISOString()).toBe(
        "2026-12-24T00:00:00.000Z",
      );
      expect(out.entry.state).toBe("x");
    });
    it("stamps the arrival time when the timestamp is not a string", () => {
      const out = map("state_history_entry", { entry: { timestamp: 5 } }) as {
        entry: { timestamp: Date };
      };
      expect(out.entry.timestamp).toBeInstanceOf(Date);
    });
  });

  it("timeline_entry and charging_session pass the whole data object through", () => {
    const entry = {
      seq: 1,
      timestamp: "T",
      kind: "future_kind",
      cpId: "CP1",
      summary: "s",
    };
    expect(map("timeline_entry", entry)).toEqual({
      type: "timeline-entry",
      entry,
    });
    const session = {
      sessionId: "x",
      cpId: "CP1",
      connectorId: 1,
      startedAt: "T",
      outcome: "completed",
    };
    expect(map("charging_session", session)).toEqual({
      type: "charging-session",
      session,
    });
  });
});
