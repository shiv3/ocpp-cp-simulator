import {
  readSnapshot,
  SnapshotRefusal,
  type StationSnapshot,
} from "../../../station-kernel/snapshot";
import type { MonitorValue } from "../../../station-kernel/monitoring";
import type { OutboxEntry } from "../transport/outboxPart";
import type { ConnectorSnapshot } from "../connector/connectorsPart";
import type { PersistedEngineState } from "../engine/ChargerState";
import type { VariableMonitor } from "../monitoring/VariableMonitor";
import { parseMonitoringBase } from "../monitoring/MonitoringStore";
import { parseStoredFacts } from "../connector/storedConnectorFacts";
import type { StationStore } from "./StationStore";
import type { ConnectorRuntimeSnapshot } from "./ConnectorRuntimeRepository";
import type { Transaction } from "../connector/Transaction";

/** What a restore did not put back, and what it could not because the snapshot
 *  was taken without it. */
export interface RestoreReport {
  /** The secrets the snapshot left out (`variables.<key>`,
   *  `modem.sim.<field>`): the station keeps what it has for them. */
  readonly missingSecrets: readonly string[];
  /** What the snapshot carries and a restart does not keep either (D3), so a
   *  restored station does not have it: slices of the station document and
   *  fields of a connector. */
  readonly notRestored: readonly string[];
}

/** The slices of the station document no table holds: a station that restarts
 *  starts them afresh, so a station restored from a snapshot does too. */
const NOT_STORED_SLICES = [
  "timers",
  "registration",
  "power",
  "reservations",
  "chargingProfiles",
] as const;

/**
 * Put the snapshot `value` of a station of OCPP `version` into `store`: the
 * same rows a station writes while it runs. A station started over that store
 * then comes back as it does after a restart, no more and no less (the
 * connectors are read back as the daemon does after it has built them). The
 * snapshot is read whole before anything is written: a refusal (not a
 * snapshot, a newer schema or part, another OCPP version) changes nothing.
 *
 * What the snapshot was taken without (its secrets) is not touched in the
 * store and is named in the report.
 */
export function restoreSnapshot(
  store: StationStore,
  value: unknown,
  version: string,
): RestoreReport {
  const snapshot = readSnapshot(value, version);
  const connectors = connectorRows(snapshot);
  const engine = engineState(snapshot);
  const outbox = outboxRows(snapshot);
  const { station } = snapshot;

  store.changed({ slice: "localAuthList", state: station.localAuthList });
  store.changed({ slice: "authorizationCache", clear: true });
  for (const entry of Object.values(
    station.authorizationCache?.entries ?? {},
  )) {
    store.changed({ slice: "authorizationCache", upsert: entry });
  }
  if (station.modem) {
    store.changed({
      slice: "modem",
      document: JSON.stringify({ v: 1, ...station.modem }),
    });
  }
  for (const [slot, variable] of Object.entries(
    station.variables?.byKey ?? {},
  )) {
    if (variable.actual === undefined) continue;
    store.changed({
      slice: "configuration",
      key: slot.slice(1),
      value: JSON.stringify(variable.actual),
    });
  }
  const monitoring = station.monitoring;
  for (const monitor of monitoring?.monitors ?? []) {
    store.changed({
      slice: "monitoring",
      save: monitor as MonitorValue as unknown as VariableMonitor,
    });
  }
  const base = parseMonitoringBase(monitoring?.base ?? "");
  if (base) store.changed({ slice: "monitoring", base });
  for (const [connectorId, runtime] of connectors) {
    store.changed({ slice: "connector", connectorId, runtime });
    store.changed({
      slice: "connectorSettings",
      connectorId,
      availability: runtime.availability,
    });
  }
  if (engine) store.changed({ slice: "engine", state: engine });
  if (outbox) {
    store.changed({ slice: "outbox", clear: true });
    for (const row of outbox) {
      store.changed({
        slice: "outbox",
        insert: { ...row, payload: JSON.stringify(row.payload) },
      });
    }
  }
  return {
    missingSecrets: snapshot.withheld,
    notRestored: [
      ...NOT_STORED_SLICES.filter((name) => station[name] !== undefined),
      ...(connectors.length > 0 ? ["connectors.error"] : []),
    ],
  };
}

const bad = (what: string): never => {
  throw new SnapshotRefusal("malformed", `the snapshot's ${what}`);
};

function connectorRows(
  snapshot: StationSnapshot,
): [number, ConnectorRuntimeSnapshot][] {
  const part = snapshot.connectors;
  if (!part) return [];
  const data = part.data as Record<string, ConnectorSnapshot> | null;
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return bad("connectors part is not a list of connectors");
  }
  return Object.entries(data).map(([id, entry]) => {
    const connectorId = Number(id);
    const runtime = entry?.runtime;
    if (
      !Number.isInteger(connectorId) ||
      connectorId < 0 ||
      typeof runtime !== "object" ||
      runtime === null ||
      typeof runtime.status !== "string" ||
      (runtime.availability !== "Operative" &&
        runtime.availability !== "Inoperative") ||
      typeof runtime.meterValueWh !== "number"
    ) {
      return bad(`connector ${id} is not a connector runtime`);
    }
    const facts = parseStoredFacts(runtime.facts);
    const { facts: _facts, ...rest } = runtime;
    return [
      connectorId,
      {
        ...rest,
        ...(facts ? { facts } : {}),
        transaction: transactionOf(runtime.transaction, id),
        scenarioPosition: null,
      },
    ];
  });
}

/** The transaction with its dates back as dates. */
function transactionOf(raw: unknown, id: string): Transaction | null {
  if (raw === null || raw === undefined) return null;
  const tx = raw as Transaction;
  const startTime = new Date(tx.startTime as unknown as string);
  if (typeof raw !== "object" || Number.isNaN(startTime.getTime())) {
    return bad(`transaction of connector ${id} has no valid start time`);
  }
  return {
    ...tx,
    startTime,
    ...(tx.stopTime
      ? { stopTime: new Date(tx.stopTime as unknown as string) }
      : {}),
  };
}

function engineState(snapshot: StationSnapshot): PersistedEngineState | null {
  const part = snapshot.engine;
  if (!part) return null;
  const data = part.data as { schema?: unknown } | null;
  if (typeof data !== "object" || data === null || data.schema !== 1) {
    return bad("engine part is not an engine state");
  }
  return data as PersistedEngineState;
}

function outboxRows(snapshot: StationSnapshot): OutboxEntry[] | null {
  const part = snapshot.outbox;
  if (!part) return null;
  if (!Array.isArray(part.data)) return bad("outbox part is not a list");
  for (const row of part.data as OutboxEntry[]) {
    if (
      typeof row?.messageId !== "string" ||
      typeof row.action !== "string" ||
      typeof row.createdAt !== "string"
    ) {
      return bad("outbox part holds a row that is not a message");
    }
  }
  return part.data as OutboxEntry[];
}
