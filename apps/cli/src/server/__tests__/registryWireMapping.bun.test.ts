import { describe, expect, test } from "bun:test";
import { LogLevel, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import {
  toChargePointEvent,
  toChargePointSnapshot,
  toConnectorSnapshot,
} from "../registryWireMapping";

const ev = (event: string, data: Record<string, unknown> = {}) =>
  ({ event, data }) as never;

describe("toChargePointEvent", () => {
  test.each([
    [ev("connected"), { type: "connected" }],
    [
      ev("disconnected", { code: 1006, reason: "gone" }),
      { type: "disconnected", code: 1006, reason: "gone" },
    ],
    [
      ev("status_change", { status: "Available" }),
      { type: "status", status: "Available" },
    ],
    [ev("error", { error: "boom" }), { type: "error", error: "boom" }],
    [
      ev("connector_status", {
        connectorId: 1,
        status: "Charging",
        previousStatus: "Preparing",
      }),
      {
        type: "connector-status",
        connectorId: 1,
        status: "Charging",
        previousStatus: "Preparing",
      },
    ],
    [
      ev("transaction_started", { connectorId: 1, transactionId: 7 }),
      { type: "connector-transaction", connectorId: 1, transactionId: 7 },
    ],
    [
      ev("transaction_stopped", { connectorId: 1, transactionId: 7 }),
      { type: "connector-transaction", connectorId: 1, transactionId: null },
    ],
    [
      ev("meter_value", { connectorId: 2, meterValue: 1500 }),
      { type: "connector-meter", connectorId: 2, meterValue: 1500 },
    ],
    [
      ev("scenario_started", { connectorId: 1, scenarioId: "s", runId: "r" }),
      { type: "scenario-started", connectorId: 1, scenarioId: "s", runId: "r" },
    ],
    [
      ev("scenario_completed", { connectorId: 1, scenarioId: "s", runId: "r" }),
      {
        type: "scenario-completed",
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
      },
    ],
    [
      ev("scenario_error", {
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
        error: "x",
      }),
      {
        type: "scenario-error",
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
        error: "x",
      },
    ],
    [
      ev("scenario_node_execute", {
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
        nodeId: "n",
      }),
      {
        type: "scenario-node-execute",
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
        nodeId: "n",
      },
    ],
    [
      ev("scenario_run_recorded", {
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
      }),
      {
        type: "scenario-run-recorded",
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
      },
    ],
    [
      ev("scenario_wait_changed", {
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
        nodeId: "n",
        kind: "extended",
      }),
      {
        type: "scenario-wait-changed",
        connectorId: 1,
        scenarioId: "s",
        runId: "r",
        nodeId: "n",
        kind: "extended",
      },
    ],
    [
      ev("connector_availability", {
        connectorId: 1,
        availability: "Inoperative",
      }),
      {
        type: "connector-availability",
        connectorId: 1,
        availability: "Inoperative",
      },
    ],
    [
      ev("connector_soc", { connectorId: 1, soc: 55 }),
      { type: "connector-soc", connectorId: 1, soc: 55 },
    ],
    [
      ev("connector_mode", { connectorId: 1, mode: "scenario" }),
      { type: "connector-mode", connectorId: 1, mode: "scenario" },
    ],
    [
      ev("connector_auto_reset", { connectorId: 1, enabled: true }),
      {
        type: "connector-auto-reset-to-available",
        connectorId: 1,
        enabled: true,
      },
    ],
    [
      ev("connector_auto_meter", { connectorId: 1, config: { a: 1 } }),
      { type: "connector-auto-meter", connectorId: 1, config: { a: 1 } },
    ],
    [
      ev("connector_ev_settings", { connectorId: 1, settings: { b: 2 } }),
      { type: "connector-ev-settings", connectorId: 1, settings: { b: 2 } },
    ],
    [
      ev("connector_charging_profile", { connectorId: 1, profile: null }),
      { type: "connector-charging-profile", connectorId: 1, profile: null },
    ],
    [
      ev("heartbeat", { intervalSeconds: 30, lastSentAt: "t" }),
      { type: "heartbeat", intervalSeconds: 30, lastSentAt: "t" },
    ],
    [
      ev("state_history_entry", { entry: { x: 1 } }),
      { type: "state-history-entry", entry: { x: 1 } },
    ],
    [
      ev("connector_removed", { connectorId: 3 }),
      { type: "connector-removed", connectorId: 3 },
    ],
  ])("maps %j", (input, expected) => {
    expect(toChargePointEvent(input)).toEqual(expected as never);
  });

  test("charging profiles are copied into a new array", () => {
    const profiles = [{ id: 1 }];
    const out = toChargePointEvent(
      ev("connector_charging_profiles", { connectorId: 1, profiles }),
    ) as unknown as { profiles: unknown[] };
    expect(out.profiles).toEqual(profiles);
    expect(out.profiles).not.toBe(profiles);
  });

  test("a log event keeps level and type when typed, else defaults", () => {
    const typed = toChargePointEvent(
      ev("log", { level: LogLevel.ERROR, type: LogType.OCPP, message: "m" }),
    ) as unknown as { entry: Record<string, unknown> };
    expect(typed.entry.level).toBe(LogLevel.ERROR);
    expect(typed.entry.type).toBe(LogType.OCPP);
    expect(typed.entry.message).toBe("m");
    expect(typed.entry.timestamp).toBeInstanceOf(Date);

    const loose = toChargePointEvent(
      ev("log", { level: "high", type: 5, message: "m" }),
    ) as unknown as { entry: Record<string, unknown> };
    expect(loose.entry.level).toBe(LogLevel.INFO);
    expect(loose.entry.type).toBe(LogType.GENERAL);
  });

  test("an event the facade does not forward gives null", () => {
    expect(toChargePointEvent(ev("boot_notification"))).toBeNull();
    expect(toChargePointEvent(ev("no_such_event"))).toBeNull();
  });
});

describe("toConnectorSnapshot", () => {
  const connector = {
    id: 1,
    status: "Charging",
    availability: "Operative",
    meterValue: 10,
    transactionId: 5,
    soc: 40,
    mode: "manual",
    autoResetToAvailable: true,
    autoMeterValueConfig: null,
    evSettings: null,
    chargingProfile: null,
    chargingProfiles: [],
    transactionStartTime: "2026-12-24T00:00:00.000Z",
    transactionTagId: "TAG",
    transactionBatteryCapacityKwh: 60,
    evConnection: "plugged",
  };

  test("the start time becomes a Date", () => {
    const s = toConnectorSnapshot(connector as never);
    expect(s.transactionStartTime).toEqual(
      new Date("2026-12-24T00:00:00.000Z"),
    );
    expect(s.transactionTagId).toBe("TAG");
    expect(s.id).toBe(1);
  });

  test("no start time stays null", () => {
    const s = toConnectorSnapshot({
      ...connector,
      transactionStartTime: null,
    } as never);
    expect(s.transactionStartTime).toBeNull();
  });
});

describe("toChargePointSnapshot", () => {
  const status = {
    id: "CP1",
    status: "Available",
    error: "",
    connectors: [],
    heartbeat: { intervalSeconds: 30, lastSentAt: null },
    networkSim: { mode: "off" },
    config: {
      wsUrl: "ws://x",
      connectors: 1,
      basicAuth: { username: "u", password: "p" },
    },
  };

  test("no config stays undefined, and no modem key is added", () => {
    const s = toChargePointSnapshot({ ...status, config: undefined } as never);
    expect(s.config).toBeUndefined();
    expect("modem" in s).toBe(false);
  });

  test("a basic auth without a password gets an empty one", () => {
    const s = toChargePointSnapshot({
      ...status,
      config: { ...status.config, basicAuth: { username: "u" } },
    } as never);
    expect(s.config?.basicAuth).toEqual({ username: "u", password: "" });
  });

  test("no basic auth is null", () => {
    const s = toChargePointSnapshot({
      ...status,
      config: { ...status.config, basicAuth: undefined },
    } as never);
    expect(s.config?.basicAuth).toBeNull();
  });

  test("the transport is redacted: header values, token in the path, proxy password", () => {
    const s = toChargePointSnapshot({
      ...status,
      config: {
        ...status.config,
        transport: {
          ws: {
            headers: { "X-Key": "secret" },
            pathSuffix: "/x?token=abc",
            proxy: "http://user:pw@proxy:3128",
          },
        },
      },
    } as never);
    const json = JSON.stringify(s);
    expect(json).not.toContain("secret");
    expect(json).not.toContain("token=abc");
    expect(json).not.toContain("pw@");
    expect(s.config?.transport?.ws?.headers).toEqual({ "X-Key": "[redacted]" });
  });

  test("behaviors and params appear only when set", () => {
    const bare = toChargePointSnapshot(status as never);
    expect(bare.config && "behaviors" in bare.config).toBe(false);
    expect(bare.config && "transport" in bare.config).toBe(false);
    const full = toChargePointSnapshot({
      ...status,
      config: { ...status.config, behaviors: ["a"], behaviorParams: { a: {} } },
    } as never);
    expect(full.config?.behaviors).toEqual(["a"]);
    expect(full.config?.behaviorParams).toEqual({ a: {} });
  });

  test("modem state is kept when present", () => {
    const s = toChargePointSnapshot({
      ...status,
      modem: { registered: true },
    } as never);
    expect(s.modem).toEqual({ registered: true } as never);
  });
});
