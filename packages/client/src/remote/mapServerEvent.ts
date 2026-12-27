import type { EventEnvelope } from "@ocpp-cp-simulator/contracts/index";
import type {
  OCPPAvailability,
  OCPPStatus,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { LogLevel, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import type { EVSettings } from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import type { ActiveChargingProfile } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";
import type { ScenarioMode } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { TimelineEntry } from "@ocpp-cp-simulator/core/cp/application/services/OperationalTimeline";
import type { ChargingSession } from "@ocpp-cp-simulator/core/cp/domain/session/ChargingSession";
import type { StateHistoryEntry } from "@ocpp-cp-simulator/core/cp/domain/services/StateSnapshot";
import type { ChargePointEvent } from "../interfaces/ChargePointService";

type CpEventEnvelope = Extract<EventEnvelope, { kind: "cp" }>;
type ServerCpEvent = CpEventEnvelope["evt"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** The instant a daemon on a simulated clock stamped the event with. */
function stationTime(evt: ServerCpEvent): { at?: Date } {
  return evt.timestamp ? { at: new Date(evt.timestamp) } : {};
}

function powerOf(data: Record<string, unknown>): { powerW?: number } {
  return typeof data.powerW === "number" ? { powerW: data.powerW } : {};
}

type CpEventMapper = (
  data: Record<string, unknown>,
  evt: ServerCpEvent,
) => ChargePointEvent | null;

/** Server event name to mapper. Each mapper returns `null` for a payload that lacks its required fields. */
const MAPPERS: Readonly<Record<string, CpEventMapper>> = {
  connected: () => {
    return { type: "connected" };
  },
  disconnected: (data) => {
    return {
      type: "disconnected",
      code: typeof data.code === "number" ? data.code : 0,
      reason: typeof data.reason === "string" ? data.reason : "",
    };
  },
  status_change: (data) => {
    return typeof data.status === "string"
      ? { type: "status", status: data.status as OCPPStatus }
      : null;
  },
  error: (data) => {
    return typeof data.error === "string"
      ? { type: "error", error: data.error }
      : null;
  },
  connector_status: (data, evt) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.status === "string" &&
      typeof data.previousStatus === "string"
    ) {
      return {
        type: "connector-status",
        connectorId: data.connectorId,
        status: data.status as OCPPStatus,
        previousStatus: data.previousStatus as OCPPStatus,
        ...powerOf(data),
        ...stationTime(evt),
      };
    }
    return null;
  },
  transaction_started: (data, evt) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.transactionId === "number"
    ) {
      return {
        type: "connector-transaction",
        connectorId: data.connectorId,
        transactionId: data.transactionId,
        ...stationTime(evt),
      };
    }
    return null;
  },
  transaction_stopped: (data, evt) => {
    if (typeof data.connectorId === "number") {
      return {
        type: "connector-transaction",
        connectorId: data.connectorId,
        transactionId: null,
        ...stationTime(evt),
      };
    }
    return null;
  },
  meter_value: (data, evt) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.meterValue === "number"
    ) {
      return {
        type: "connector-meter",
        connectorId: data.connectorId,
        meterValue: data.meterValue,
        ...powerOf(data),
        ...stationTime(evt),
      };
    }
    return null;
  },
  log: (data, evt) => {
    const level =
      typeof data.level === "number" ? (data.level as LogLevel) : LogLevel.INFO;
    const typeStr =
      typeof data.type === "string" ? (data.type as LogType) : LogType.GENERAL;
    const message = typeof data.message === "string" ? data.message : "";
    const ts = evt.timestamp ? new Date(evt.timestamp) : new Date();
    return {
      type: "log",
      entry: { timestamp: ts, level, type: typeStr, message },
    };
  },
  connector_availability: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.availability === "string"
    ) {
      return {
        type: "connector-availability",
        connectorId: data.connectorId,
        availability: data.availability as OCPPAvailability,
      };
    }
    return null;
  },
  connector_soc: (data) => {
    if (typeof data.connectorId === "number") {
      return {
        type: "connector-soc",
        connectorId: data.connectorId,
        soc: typeof data.soc === "number" ? data.soc : null,
      };
    }
    return null;
  },
  connector_mode: (data) => {
    if (typeof data.connectorId === "number" && typeof data.mode === "string") {
      return {
        type: "connector-mode",
        connectorId: data.connectorId,
        mode: data.mode as ScenarioMode,
      };
    }
    return null;
  },
  connector_auto_reset: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.enabled === "boolean"
    ) {
      return {
        type: "connector-auto-reset-to-available",
        connectorId: data.connectorId,
        enabled: data.enabled,
      };
    }
    return null;
  },
  connector_auto_meter: (data) => {
    if (typeof data.connectorId === "number" && isRecord(data.config)) {
      return {
        type: "connector-auto-meter",
        connectorId: data.connectorId,
        config: data.config as unknown as AutoMeterValueConfig,
      };
    }
    return null;
  },
  connector_ev_settings: (data) => {
    if (typeof data.connectorId === "number" && isRecord(data.settings)) {
      return {
        type: "connector-ev-settings",
        connectorId: data.connectorId,
        settings: data.settings as unknown as EVSettings,
      };
    }
    return null;
  },
  connector_charging_profile: (data) => {
    if (typeof data.connectorId === "number") {
      return {
        type: "connector-charging-profile",
        connectorId: data.connectorId,
        profile: isRecord(data.profile)
          ? (data.profile as unknown as ActiveChargingProfile)
          : null,
      };
    }
    return null;
  },
  connector_charging_profiles: (data) => {
    if (typeof data.connectorId === "number" && Array.isArray(data.profiles)) {
      return {
        type: "connector-charging-profiles",
        connectorId: data.connectorId,
        profiles: data.profiles as unknown as ActiveChargingProfile[],
      };
    }
    return null;
  },
  scenario_started: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.scenarioId === "string"
    ) {
      return {
        type: "scenario-started",
        connectorId: data.connectorId,
        scenarioId: data.scenarioId,
        ...(typeof data.runId === "string" ? { runId: data.runId } : {}),
      };
    }
    return null;
  },
  scenario_completed: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.scenarioId === "string"
    ) {
      return {
        type: "scenario-completed",
        connectorId: data.connectorId,
        scenarioId: data.scenarioId,
        ...(typeof data.runId === "string" ? { runId: data.runId } : {}),
      };
    }
    return null;
  },
  scenario_error: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.scenarioId === "string" &&
      typeof data.error === "string"
    ) {
      return {
        type: "scenario-error",
        connectorId: data.connectorId,
        scenarioId: data.scenarioId,
        ...(typeof data.runId === "string" ? { runId: data.runId } : {}),
        error: data.error,
      };
    }
    return null;
  },
  scenario_node_execute: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.scenarioId === "string" &&
      typeof data.nodeId === "string"
    ) {
      return {
        type: "scenario-node-execute",
        connectorId: data.connectorId,
        scenarioId: data.scenarioId,
        ...(typeof data.runId === "string" ? { runId: data.runId } : {}),
        nodeId: data.nodeId,
      };
    }
    return null;
  },
  timeline_entry: (data) => {
    // Consumers ignore kinds they do not know (format 1.x), so the kind
    // is not checked against this build's list.
    if (
      typeof data.seq === "number" &&
      typeof data.timestamp === "string" &&
      typeof data.kind === "string" &&
      typeof data.cpId === "string" &&
      typeof data.summary === "string"
    ) {
      return {
        type: "timeline-entry",
        entry: data as unknown as TimelineEntry,
      };
    }
    return null;
  },
  charging_session: (data) => {
    if (
      typeof data.sessionId === "string" &&
      typeof data.cpId === "string" &&
      typeof data.connectorId === "number" &&
      typeof data.startedAt === "string" &&
      typeof data.outcome === "string"
    ) {
      return {
        type: "charging-session",
        session: data as unknown as ChargingSession,
      };
    }
    return null;
  },
  scenario_run_recorded: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.scenarioId === "string" &&
      typeof data.runId === "string"
    ) {
      return {
        type: "scenario-run-recorded",
        connectorId: data.connectorId,
        scenarioId: data.scenarioId,
        runId: data.runId,
      };
    }
    return null;
  },
  scenario_wait_changed: (data) => {
    if (
      typeof data.connectorId === "number" &&
      typeof data.scenarioId === "string" &&
      typeof data.nodeId === "string" &&
      (data.kind === "extend" ||
        data.kind === "retry" ||
        data.kind === "continue")
    ) {
      return {
        type: "scenario-wait-changed",
        connectorId: data.connectorId,
        scenarioId: data.scenarioId,
        ...(typeof data.runId === "string" ? { runId: data.runId } : {}),
        nodeId: data.nodeId,
        kind: data.kind,
      };
    }
    return null;
  },
  connector_removed: (data) => {
    if (typeof data.connectorId === "number") {
      return {
        type: "connector-removed",
        connectorId: data.connectorId,
      };
    }
    return null;
  },
  heartbeat: (data) => {
    if (typeof data.intervalSeconds === "number") {
      return {
        type: "heartbeat",
        intervalSeconds: data.intervalSeconds,
        lastSentAt:
          typeof data.lastSentAt === "string" ? data.lastSentAt : null,
      };
    }
    return null;
  },
  state_history_entry: (data) => {
    if (isRecord(data.entry)) {
      const raw = data.entry as Record<string, unknown>;
      const timestamp =
        typeof raw.timestamp === "string"
          ? new Date(raw.timestamp)
          : new Date();
      return {
        type: "state-history-entry",
        entry: { ...raw, timestamp } as unknown as StateHistoryEntry,
      };
    }
    return null;
  },
};

export function mapServerEventToChargePointEvent(
  evt: ServerCpEvent,
): ChargePointEvent | null {
  const data = isRecord(evt.data) ? evt.data : {};
  if (!Object.hasOwn(MAPPERS, evt.event)) return null;
  return MAPPERS[evt.event](data, evt);
}
