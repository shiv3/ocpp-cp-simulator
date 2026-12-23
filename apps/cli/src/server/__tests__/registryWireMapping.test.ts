import { describe, expect, it } from "vitest";
import { LogLevel, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import type { CLIEvent } from "../../service";
import type { ChargePointStatus } from "../../types";
import {
  toChargePointEvent,
  toConnectorSnapshot,
} from "../registryWireMapping";

// registryWireMapping.ts turns the daemon's CLI events (service/cliEvents.ts)
// into the ChargePointEvent union of packages/client
// (interfaces/ChargePointService.ts) that RegistryChargePointService hands to
// the web console. One case per CLI event kind the union has a member for;
// every other kind is not forwarded (null).

// Data loosely typed: the cases carry only the fields the mapping reads.
type Case = [string, unknown, unknown];

const PROFILE = { id: 7, stackLevel: 0 };

const CASES: Case[] = [
  ["connected", {}, { type: "connected" }],
  [
    "disconnected",
    { code: 1006, reason: "gone" },
    { type: "disconnected", code: 1006, reason: "gone" },
  ],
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
    { connectorId: 2, transactionId: 42, tagId: "TAG" },
    { type: "connector-transaction", connectorId: 2, transactionId: 42 },
  ],
  // A stopped transaction clears the connector's transaction: the console
  // sees the same event kind with transactionId null.
  [
    "transaction_stopped",
    { connectorId: 2, transactionId: 42 },
    { type: "connector-transaction", connectorId: 2, transactionId: null },
  ],
  [
    "meter_value",
    { connectorId: 1, meterValue: 1234 },
    { type: "connector-meter", connectorId: 1, meterValue: 1234 },
  ],
  [
    "scenario_started",
    { connectorId: 1, scenarioId: "s", runId: "r" },
    { type: "scenario-started", connectorId: 1, scenarioId: "s", runId: "r" },
  ],
  [
    "scenario_completed",
    { connectorId: 1, scenarioId: "s", runId: "r" },
    {
      type: "scenario-completed",
      connectorId: 1,
      scenarioId: "s",
      runId: "r",
    },
  ],
  [
    "scenario_error",
    { connectorId: 1, scenarioId: "s", runId: "r", error: "x" },
    {
      type: "scenario-error",
      connectorId: 1,
      scenarioId: "s",
      runId: "r",
      error: "x",
    },
  ],
  [
    "scenario_node_execute",
    { connectorId: 1, scenarioId: "s", runId: "r", nodeId: "n" },
    {
      type: "scenario-node-execute",
      connectorId: 1,
      scenarioId: "s",
      runId: "r",
      nodeId: "n",
    },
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
  [
    "scenario_wait_changed",
    { connectorId: 1, scenarioId: "s", runId: "r", nodeId: "n", kind: "skip" },
    {
      type: "scenario-wait-changed",
      connectorId: 1,
      scenarioId: "s",
      runId: "r",
      nodeId: "n",
      kind: "skip",
    },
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
    "connector_soc",
    { connectorId: 1, soc: null },
    { type: "connector-soc", connectorId: 1, soc: null },
  ],
  [
    "connector_mode",
    { connectorId: 1, mode: "scenario" },
    { type: "connector-mode", connectorId: 1, mode: "scenario" },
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
    "connector_auto_meter",
    { connectorId: 1, config: { enabled: true } },
    { type: "connector-auto-meter", connectorId: 1, config: { enabled: true } },
  ],
  [
    "connector_ev_settings",
    { connectorId: 1, settings: { batteryCapacityKwh: 60 } },
    {
      type: "connector-ev-settings",
      connectorId: 1,
      settings: { batteryCapacityKwh: 60 },
    },
  ],
  [
    "connector_charging_profile",
    { connectorId: 1, profile: PROFILE },
    { type: "connector-charging-profile", connectorId: 1, profile: PROFILE },
  ],
  [
    "connector_charging_profiles",
    { connectorId: 1, profiles: [PROFILE] },
    {
      type: "connector-charging-profiles",
      connectorId: 1,
      profiles: [PROFILE],
    },
  ],
  [
    "heartbeat",
    { intervalSeconds: 300, lastSentAt: "2026-12-24T00:00:00.000Z" },
    {
      type: "heartbeat",
      intervalSeconds: 300,
      lastSentAt: "2026-12-24T00:00:00.000Z",
    },
  ],
  [
    "state_history_entry",
    { entry: { id: "e1" } },
    { type: "state-history-entry", entry: { id: "e1" } },
  ],
  [
    "connector_removed",
    { connectorId: 3 },
    { type: "connector-removed", connectorId: 3 },
  ],
];

const ev = (event: string, data: unknown) => ({ event, data }) as CLIEvent;

describe("toChargePointEvent", () => {
  it.each(CASES)("%s", (event, data, expected) => {
    expect(toChargePointEvent(ev(event, data))).toEqual(expected);
  });

  it("copies the profile list instead of sharing the event's array", () => {
    const profiles = [PROFILE];
    const out = toChargePointEvent(
      ev("connector_charging_profiles", { connectorId: 1, profiles }),
    ) as { profiles: unknown[] };
    expect(out.profiles).not.toBe(profiles);
  });

  it("maps a log event with its level and type, defaulting both when absent", () => {
    const out = toChargePointEvent(
      ev("log", { level: LogLevel.ERROR, type: LogType.OCPP, message: "m" }),
    ) as { type: string; entry: Record<string, unknown> };
    expect(out.type).toBe("log");
    expect(out.entry).toMatchObject({
      level: LogLevel.ERROR,
      type: LogType.OCPP,
      message: "m",
    });
    expect(out.entry.timestamp).toBeInstanceOf(Date);
    const bare = toChargePointEvent(ev("log", { message: "m" })) as {
      entry: Record<string, unknown>;
    };
    expect(bare.entry).toMatchObject({
      level: LogLevel.INFO,
      type: LogType.GENERAL,
    });
  });

  it.each([
    "boot_notification",
    "status_notification_suppressed",
    "scenario_state_changed",
    "timeline_entry",
    "charging_session",
    "no_such_event",
  ])("%s is not forwarded (null)", (event) => {
    expect(toChargePointEvent(ev(event, {}))).toBeNull();
  });
});

describe("toConnectorSnapshot", () => {
  const base = {
    id: 1,
    status: "Charging",
    availability: "Operative",
    meterValue: 10,
    transactionId: 5,
    soc: 50,
    mode: "manual",
    autoResetToAvailable: true,
    autoMeterValueConfig: null,
    evSettings: null,
    chargingProfile: null,
    chargingProfiles: [],
    transactionStartTime: "2026-12-24T01:02:03.000Z",
    transactionTagId: "TAG",
    transactionBatteryCapacityKwh: 60,
    evConnection: null,
  } as unknown as ChargePointStatus["connectors"][number];

  it("keeps the connector fields and turns the start time into a Date", () => {
    const snap = toConnectorSnapshot(base);
    expect(snap).toMatchObject({
      id: 1,
      status: "Charging",
      availability: "Operative",
      meterValue: 10,
      transactionId: 5,
      soc: 50,
      transactionTagId: "TAG",
      transactionBatteryCapacityKwh: 60,
    });
    expect(snap.transactionStartTime).toEqual(
      new Date("2026-12-24T01:02:03.000Z"),
    );
  });

  it("an idle connector has no start time", () => {
    const snap = toConnectorSnapshot({
      ...base,
      transactionId: null,
      transactionStartTime: null,
    } as unknown as ChargePointStatus["connectors"][number]);
    expect(snap.transactionId).toBeNull();
    expect(snap.transactionStartTime).toBeNull();
  });
});
