import { parseOcppVersion } from "../../../domain/types/OcppVersion";
import { defaultPayloadFromSchema } from "./defaultPayload";
import {
  SCHEMA_SETS,
  schemaOf,
  type SchemaSet,
} from "../../../shared/ocppSchemaSets";
import { outgoingV16Warning } from "./validateV16";
import { outgoingV201Warning } from "./validateV201";
import { outgoingV21Warning } from "./validateV21";

/**
 * What an expert OCPP call (#389) may send on one OCPP-J version: the
 * station-initiated actions, the same outgoing schema check normal traffic
 * runs, and a starting payload per action. Browser-safe — the schemas are
 * static imports — so the console builds its form from it too.
 */
export interface OcppCallCatalog {
  readonly actions: readonly string[];
  /** OCPP 2.1 SEND actions (message type 6, no response); empty before 2.1. */
  readonly sendActions: readonly string[];
  isSupported(action: string): boolean;
  isSendSupported(action: string): boolean;
  /** The codec's outgoing warning: null when the payload is schema-valid. */
  validate(action: string, payload: unknown): string | null;
  defaultPayload(action: string): Record<string, unknown>;
  /** The action's vendored request schema (the one `validate` checks against
   *  and `defaultPayload` is built from), or null for an unknown action. The
   *  console's form reads field metadata from it (#1084). */
  requestSchema(action: string): object | null;
}

// Station→CSMS CALLs. A test pins each list against the version's request
// schemas and its inbound (CSMS→station) registry: every request schema is on
// exactly one side, DataTransfer on both.
const V16_ACTIONS = [
  "Authorize",
  "BootNotification",
  "DataTransfer",
  "DiagnosticsStatusNotification",
  "FirmwareStatusNotification",
  "Heartbeat",
  "MeterValues",
  "StartTransaction",
  "StatusNotification",
  "StopTransaction",
  // 1.6 Security Whitepaper
  "LogStatusNotification",
  "SecurityEventNotification",
  "SignCertificate",
  "SignedFirmwareStatusNotification",
] as const;

const V201_ACTIONS = [
  "Authorize",
  "BootNotification",
  "ClearedChargingLimit",
  "DataTransfer",
  "FirmwareStatusNotification",
  "Get15118EVCertificate",
  "GetCertificateStatus",
  "Heartbeat",
  "LogStatusNotification",
  "MeterValues",
  "NotifyChargingLimit",
  "NotifyCustomerInformation",
  "NotifyDisplayMessages",
  "NotifyEVChargingNeeds",
  "NotifyEVChargingSchedule",
  "NotifyEvent",
  "NotifyMonitoringReport",
  "NotifyReport",
  "PublishFirmwareStatusNotification",
  "ReportChargingProfiles",
  "ReservationStatusUpdate",
  "SecurityEventNotification",
  "SignCertificate",
  "StatusNotification",
  "TransactionEvent",
] as const;

// 2.1 keeps every 2.0.1 station message and adds these. Its
// NotifyPeriodicEventStream is an OCPP-J SEND (no response), not a CALL: it is
// in `V21_SEND_ACTIONS`.
const V21_ACTIONS = [
  ...V201_ACTIONS,
  "BatterySwap",
  "ClosePeriodicEventStream",
  "GetCertificateChainStatus",
  "NotifyDERAlarm",
  "NotifyDERStartStop",
  "NotifyPriorityCharging",
  "NotifySettlement",
  "OpenPeriodicEventStream",
  "PullDynamicScheduleUpdate",
  "ReportDERControl",
  "VatNumberValidation",
].sort();

// Station-initiated SEND messages (RPC message type 6, 2.1 Part 2 FR.07).
const V21_SEND_ACTIONS = ["NotifyPeriodicEventStream"] as const;

function buildCatalog(
  actions: readonly string[],
  sendActions: readonly string[],
  set: SchemaSet,
  outgoingWarning: (action: string, payload: unknown) => string | null,
): OcppCallCatalog {
  const supported = new Set(actions);
  const sendSupported = new Set(sendActions);
  const schema = (action: string): object | null =>
    sendSupported.has(action)
      ? schemaOf(set, "send", action)
      : schemaOf(set, "request", action);
  return {
    actions,
    sendActions,
    isSupported: (action) => supported.has(action),
    isSendSupported: (action) => sendSupported.has(action),
    validate: outgoingWarning,
    requestSchema: (action) =>
      sendSupported.has(action) || supported.has(action)
        ? schema(action)
        : null,
    defaultPayload: (action) => {
      const found = schema(action);
      return found
        ? (defaultPayloadFromSchema(found) as Record<string, unknown>)
        : {};
    },
  };
}

const V16_CATALOG = buildCatalog(
  V16_ACTIONS,
  [],
  SCHEMA_SETS.V16,
  outgoingV16Warning,
);
const V201_CATALOG = buildCatalog(
  V201_ACTIONS,
  [],
  SCHEMA_SETS.V201,
  outgoingV201Warning,
);
const V21_CATALOG = buildCatalog(
  V21_ACTIONS,
  V21_SEND_ACTIONS,
  SCHEMA_SETS.V21,
  outgoingV21Warning,
);

/** The catalog for an OCPP-J version; null for SOAP (1.2, 1.5, 1.6-S), whose
 *  envelopes are built per operation and have no arbitrary-action path. */
export function getOcppCallCatalog(
  ocppVersion: string,
): OcppCallCatalog | null {
  switch (parseOcppVersion(ocppVersion)) {
    case "OCPP-1.6J":
      return V16_CATALOG;
    case "OCPP-2.0.1":
      return V201_CATALOG;
    case "OCPP-2.1":
      return V21_CATALOG;
    default:
      return null;
  }
}
