import {
  readSnapshot,
  SnapshotRefusal,
  type StationSnapshot,
} from "../../../station-kernel/snapshot";
import type { ReservationValue } from "../../../station-kernel/reservations";
import type {
  ChargingProfilesState,
  ChargingProfileValue,
} from "../../../station-kernel/chargingProfiles";
import { project16Status } from "../../../station-kernel/projections";
import type { MonitorValue } from "../../../station-kernel/monitoring";
import type { OutboxEntry } from "../transport/outboxPart";
import type { ConnectorSnapshot } from "../connector/connectorsPart";
import type {
  LiveConnectorState,
  VehicleAtConnector,
} from "../connector/ConnectorLiveState";
import { assertRequiredFieldsKept } from "../connector/EVSettings";
import { withNormalizedChargingCurve } from "../connector/ChargingCurve";
import {
  isSavedConnection,
  type SavedConnection,
} from "../charge-point/StationContinuation";
import type { StationDocument } from "../../../station-kernel/stationDocument";
import type { TariffCostState } from "../../../station-kernel/tariffCost";
import { VEHICLE_NOT_RESTORED } from "./continueConnectors";
import type { PersistedEngineState } from "../engine/ChargerState";
import type { VariableMonitor } from "../monitoring/VariableMonitor";
import { parseMonitoringBase } from "../monitoring/MonitoringStore";
import { parseStoredFacts } from "../connector/storedConnectorFacts";
import type { AvailabilityState } from "../../../station-kernel/availability";
import type { StationTopology } from "../topology/StationTopology";
import type { OCPPAvailability } from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";
import type { StationChange, StationStore } from "./StationStore";
import type { ConnectorRuntimeSnapshot } from "./ConnectorRuntimeRepository";
import type { Transaction } from "../connector/Transaction";
import type { OCPPStatus } from "../types/OcppTypes";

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
  /** Connectors whose open transaction was left out (see
   *  {@link RestoreOptions.keepOpenSession}). */
  readonly droppedOpenSessions: readonly number[];
  /** Connectors whose availability change, scheduled for the end of the
   *  dropped session, took effect at once. */
  readonly appliedAvailability: readonly number[];
  /** Waiting messages left out (see {@link RestoreOptions.keepWaitingMessages}). */
  readonly droppedMessages: number;
  /** Reservations the restore was asked to keep (`keepReservations`) that had
   *  lapsed by the station's clock: they are gone, as after a connection loss. */
  readonly lapsedReservations: number;
  /** Charging profiles the restore was asked to keep (`keepChargingProfiles`)
   *  that were left out: those over by the station's clock, and every
   *  `TxProfile` whose session is not restored (without `keepOpenSession`, all
   *  of them). */
  readonly droppedProfiles: number;
}

/** The slices of the station document no table holds: a station that restarts
 *  starts them afresh, so a station restored from a snapshot does too, but for
 *  what {@link RestoreOptions} keep. */
const NOT_STORED_SLICES = [
  "timers",
  "registration",
  "power",
  "reservations",
  "chargingProfiles",
  "tariffCost",
  "externalLimits",
  "faults",
  "derControls",
  "allowedEnergyTransfer",
] as const;

/** What a restore keeps of another station's live traffic. Both default to
 *  leaving it out: a station restored from a file must not carry on a session
 *  or replay messages that belong to a transaction its CSMS never saw. */
export interface RestoreOptions {
  /** Keep a connector's open transaction. Off: the connector comes back
   *  without it, idle (Preparing with the cable in, else Available). On, the
   *  caller also puts back what no row holds, with `continueConnectors`, once
   *  the station runs. */
  readonly keepOpenSession?: boolean;
  /** Keep the messages waiting for delivery. Off: the outbox comes back
   *  empty. */
  readonly keepWaitingMessages?: boolean;
  /** Keep the reservations of the file that have not expired by the station's
   *  clock, with their expiry deadlines, and the connectors as they are held
   *  (`continueConnectors` puts them back once the station runs). Off: the
   *  station has none, as after a restart. */
  readonly keepReservations?: boolean;
  /** Keep the charging profiles of the file (those that are not over by the
   *  station's clock) and apply them as the CSMS installed them. Off: the
   *  station has none, as after a restart. */
  readonly keepChargingProfiles?: boolean;
  /** Go on with the connection of the file: what the station knows of its last
   *  BootNotification, and a reconnect as after a loss of the network, at once
   *  if it was connected and when the next attempt was due if it waited for
   *  one. Off: the station is disconnected and boots at its next connect, as
   *  after a restart. */
  readonly keepConnection?: boolean;
}

/** A row of the stored availability (connector 0: the station). */
type StoredAvailability = Omit<
  Extract<StationChange, { slice: "connectorSettings" }>,
  "slice"
>;

/** A snapshot read and checked, ready to be written. */
export interface RestorePlan {
  readonly snapshot: StationSnapshot;
  readonly connectors: [number, ConnectorRuntimeSnapshot][];
  readonly availability: readonly StoredAvailability[];
  readonly engine: PersistedEngineState | null;
  readonly outbox: OutboxEntry[] | null;
  /** What no row holds, for `continueConnectors`; absent when the open sessions
   *  are left out. */
  readonly live?: readonly [number, LiveConnectorState][];
  /** The reservations to put back, with `keepReservations`. */
  readonly reservations?: readonly ReservationValue[];
  /** The charging profiles to put back (station layer first, then each
   *  connector's), with `keepChargingProfiles`. */
  readonly profiles?: readonly ChargingProfileValue[];
  /** The connection to go on with, with `keepConnection`. */
  readonly connection?: SavedConnection;
  /** What the station shows of tariff and cost, with `keepOpenSession`. */
  readonly tariffCost?: TariffCostState;
  /** What the outage or the restart the station was in took off it and
   *  remembers. */
  readonly heldInOutage: {
    readonly reservations: boolean;
    readonly profiles: boolean;
  };
  readonly report: RestoreReport;
}

/**
 * Read `value`, a snapshot of a station of OCPP `version`, whole and check it:
 * a refusal (not a snapshot, a newer schema or part, another OCPP version, a
 * part that is not what it says) is thrown here, before anything is written.
 * `topology` is the station's (#628; the caller compared it). On 2.x, and when
 * an EVSE has several connectors, the availability comes back on its levels.
 */
export function planRestore(
  value: unknown,
  version: string,
  options: RestoreOptions = {},
  topology?: StationTopology,
): RestorePlan {
  const snapshot = readSnapshot(value, version);
  const read = connectorRows(snapshot);
  const droppedOpenSessions: number[] = [];
  const appliedAvailability: number[] = [];
  const connectors = read.map(
    ([id, runtime]): [number, ConnectorRuntimeSnapshot] => {
      if (options.keepOpenSession || !isOpen(runtime.transaction)) {
        return [id, runtime];
      }
      droppedOpenSessions.push(id);
      const idle = withoutSession(runtime);
      if (idle.availability !== runtime.availability) {
        appliedAvailability.push(id);
      }
      return [id, idle];
    },
  );
  const engine = engineState(snapshot);
  const rows = outboxRows(snapshot);
  const outbox = options.keepWaitingMessages || !rows ? rows : [];
  const { station } = snapshot;
  const live = liveConnectors(snapshot);
  const connection = connectionOf(snapshot);
  checkConnectionSlices(station);
  const tariffCost = tariffCostOf(station.tariffCost);
  const heldInOutage = {
    reservations:
      (connection?.outage?.reservations.length ?? 0) > 0 ||
      (connection?.reservationsForBoot?.length ?? 0) > 0,
    profiles: (connection?.outage?.profiles.length ?? 0) > 0,
  };
  return {
    snapshot,
    connectors,
    ...(options.keepOpenSession && { live }),
    ...(options.keepReservations && {
      reservations: reservationsOf(station.reservations),
    }),
    ...(options.keepChargingProfiles && {
      profiles: profilesOfSlice(station.chargingProfiles),
    }),
    ...(options.keepConnection && { connection }),
    ...(options.keepOpenSession && { tariffCost }),
    availability:
      (topology && !topology.isIdentity) ||
      (isOcpp2Version(version) && station.availability)
        ? availabilityLevels(
            station.availability,
            connectors.map(([id]) => id),
            topology,
            droppedOpenSessions,
          )
        : [
            // 1.6, and a 2.x file that names no level: what is in force at a
            // connector is its own. Only an Inoperative station writes its row.
            ...(!station.availability?.station
              ? []
              : [
                  {
                    connectorId: 0,
                    availability: "Inoperative" as OCPPAvailability,
                  },
                ]),
            ...connectors.map(([connectorId, { availability }]) => ({
              connectorId,
              availability,
            })),
          ],
    engine,
    outbox,
    heldInOutage,
    report: {
      missingSecrets: snapshot.withheld,
      notRestored: [
        ...NOT_STORED_SLICES.filter(
          (name) =>
            station[name] !== undefined ||
            (name === "reservations" && heldInOutage.reservations) ||
            (name === "chargingProfiles" && heldInOutage.profiles),
        ),
        ...((connection ? connection.link !== "off" : options.keepConnection)
          ? ["connection"]
          : []),
        ...(connectors.length > 0
          ? ["connectors.error", VEHICLE_NOT_RESTORED]
          : []),
      ],
      droppedOpenSessions,
      appliedAvailability,
      droppedMessages: options.keepWaitingMessages ? 0 : (rows?.length ?? 0),
      lapsedReservations: 0,
      droppedProfiles: 0,
    },
  };
}

/**
 * Put the snapshot `value` of a station of OCPP `version` into `store`: the
 * same rows a station writes while it runs. A station started over that store
 * then comes back as it does after a restart, no more and no less (the
 * connectors are read back as the daemon does once it has built them). The
 * snapshot is read whole before anything is written ({@link planRestore}): a
 * refusal changes nothing. A write that fails half way leaves a mixture; the
 * importer runs this in one database transaction.
 *
 * What the snapshot was taken without (its secrets) is not touched in the
 * store and is named in the report.
 */
export function restoreSnapshot(
  store: StationStore,
  value: unknown,
  version: string,
  options: RestoreOptions = {},
  topology?: StationTopology,
): RestoreReport {
  const plan = planRestore(value, version, options, topology);
  applyRestore(store, plan);
  return plan.report;
}

/** Write a {@link RestorePlan} into `store`. */
export function applyRestore(store: StationStore, plan: RestorePlan): void {
  const { snapshot, connectors, engine, outbox } = plan;
  const { station } = snapshot;

  store.changed({ slice: "localAuthList", state: station.localAuthList });
  store.changed({ slice: "authorizationCache", clear: true });
  for (const entry of Object.values(
    station.authorizationCache?.entries ?? {},
  )) {
    store.changed({ slice: "authorizationCache", upsert: entry });
  }
  if (isOcpp2Version(snapshot.protocol.version)) {
    store.changed({
      slice: "displayMessages",
      replaceAll: station.displayMessages ?? [],
    });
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
  }
  for (const row of plan.availability) {
    store.changed({ slice: "connectorSettings", ...row });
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
}

/** What `AvailabilityLevels.persist` stores for these levels. The change that
 *  waited for a dropped session is the connector's own now. */
function availabilityLevels(
  levels: AvailabilityState | undefined,
  connectorIds: readonly number[],
  topology: StationTopology | undefined,
  dropped: readonly number[],
): StoredAvailability[] {
  const stored = (inoperative: boolean | undefined): OCPPAvailability =>
    inoperative ? "Inoperative" : "Operative";
  return [
    { connectorId: 0, availability: stored(levels?.station) },
    ...connectorIds.map((connectorId) => {
      const evseId = topology?.siblingsOf(connectorId).length
        ? topology.evseOf(connectorId)
        : undefined;
      const waited = dropped.includes(connectorId)
        ? levels?.scheduled?.[connectorId]
        : undefined;
      return {
        connectorId,
        availability:
          waited ?? stored(levels?.connectors?.includes(connectorId)),
        ...(evseId !== undefined && {
          evseAvailability: stored(levels?.evses?.includes(evseId)),
        }),
      };
    }),
  ];
}

const isOpen = (transaction: Transaction | null): boolean =>
  transaction !== null && !transaction.stopTime;

/**
 * The runtime without its open session, decided on the facts and not on a
 * guessed status. The session, what the energy was doing and the "in use"
 * hold of an Inoperative connector go; a fault, a withdrawal and a reservation
 * stay, so the connector shows what it would show with no session. An
 * availability change that was scheduled for the end of the session takes
 * effect now (the session that would have applied it is gone) and is named in
 * the report. A snapshot without facts (an older build's) is read by its
 * status, which keeps Faulted, Unavailable and Reserved.
 */
function withoutSession(
  runtime: ConnectorRuntimeSnapshot,
): ConnectorRuntimeSnapshot {
  const scheduled = runtime.scheduledAvailability;
  const availability =
    scheduled !== null && scheduled !== runtime.availability
      ? scheduled
      : runtime.availability;
  const plugged =
    runtime.cablePlugged ??
    (runtime.status !== "Available" && runtime.status !== "Unavailable");
  const base = {
    ...runtime,
    availability,
    scheduledAvailability: null,
    transaction: null,
    socAwaitsNextTransaction: false,
  };
  if (!runtime.facts) {
    const kept = ["Faulted", "Reserved"].includes(runtime.status)
      ? runtime.status
      : availability === "Inoperative"
        ? "Unavailable"
        : plugged
          ? "Preparing"
          : "Available";
    return { ...base, status: kept as OCPPStatus };
  }
  const facts = {
    ...runtime.facts,
    inSession: false,
    sessionHidden: false,
    finishing: false,
    inoperativeOverridden: false,
    energyTransfer: "idle" as const,
  };
  const status = project16Status({
    ...facts,
    cable: plugged ? "plugged" : "unplugged",
    evReady: true,
    energyOfferSuspended: false,
    energyHeld: false,
    operative: availability === "Operative",
    // Follows from the other connectors of the EVSE once they are restored.
    blocked: false,
  });
  return { ...base, facts, status: status as OCPPStatus };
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

/** The vehicle and the metering of each connector, checked. */
function liveConnectors(
  snapshot: StationSnapshot,
): [number, LiveConnectorState][] {
  const data = (snapshot.connectors?.data ?? {}) as Record<
    string,
    ConnectorSnapshot
  >;
  return Object.entries(data).map(([id, { vehicle, metering, seconds }]) => {
    if (vehicle !== undefined && !isVehicle(vehicle)) {
      return bad(`connector ${id} has a vehicle this build cannot read`);
    }
    if (
      metering !== undefined &&
      !(
        Number.isFinite(metering?.integratedAt) &&
        Math.abs(metering.carryWh) <= 1
      )
    ) {
      return bad(`connector ${id} has a metering state that is not one`);
    }
    if (
      seconds !== undefined &&
      ![seconds?.register ?? 0, seconds?.vehicle ?? 0].every(Number.isFinite)
    ) {
      return bad(`connector ${id} has seconds that are not instants`);
    }
    return [Number(id), { vehicle, metering, seconds }];
  });
}

function isVehicle(vehicle: VehicleAtConnector): boolean {
  const settings = vehicle?.settings;
  if (
    typeof settings?.modelName !== "string" ||
    ![
      settings.batteryCapacityKwh,
      settings.maxChargingPowerKw,
      settings.initialSoc,
      settings.targetSoc,
    ].every(Number.isFinite) ||
    typeof vehicle.overridden !== "boolean" ||
    !(vehicle.connectedAt === null || Number.isFinite(vehicle.connectedAt))
  ) {
    return false;
  }
  try {
    assertRequiredFieldsKept(settings);
    withNormalizedChargingCurve(settings);
    return true;
  } catch {
    return false;
  }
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

/** The reservations of the file, checked. */
function reservationsOf(
  list: readonly ReservationValue[] | undefined,
): ReservationValue[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return bad("reservations are not a list");
  const text = (value: unknown) =>
    value === undefined || typeof value === "string";
  for (const r of list) {
    if (
      !Number.isInteger(r?.reservationId) ||
      !Number.isInteger(r.connectorId) ||
      !Number.isFinite(r.expiresAt) ||
      !Number.isFinite(r.createdAt) ||
      typeof r.idTag !== "string" ||
      !text(r.parentIdTag) ||
      !text(r.connectorType)
    ) {
      return bad("reservations hold one that is not a reservation");
    }
  }
  return [...list];
}

/** The charging profiles of the file, checked, the station layer first. */
function profilesOfSlice(
  state: ChargingProfilesState | undefined,
): ChargingProfileValue[] {
  if (state === undefined) return [];
  if (typeof state !== "object" || state === null) {
    return bad("charging profiles are not a document");
  }
  return [
    ...profilesOf(state.station ?? []),
    ...Object.entries(state.connectors ?? {})
      .sort(([a], [b]) => Number(a) - Number(b))
      .flatMap(([, list]) => profilesOf(list)),
  ];
}

function profilesOf(
  list: readonly ChargingProfileValue[],
): ChargingProfileValue[] {
  if (!Array.isArray(list))
    return bad("charging profiles hold a list that is not one");
  for (const p of list) {
    if (
      !Number.isInteger(p?.chargingProfileId) ||
      !Number.isInteger(p.connectorId) ||
      !Array.isArray(p.chargingSchedulePeriods) ||
      !p.chargingSchedulePeriods.every((period: { startPeriod?: unknown }) =>
        Number.isFinite(period?.startPeriod),
      )
    ) {
      return bad("charging profiles hold one that is not a profile");
    }
  }
  return [...list];
}

/** The connection of the file, checked with all that is put back with it; none
 *  in the file of an older build. */
function connectionOf(snapshot: StationSnapshot): SavedConnection | undefined {
  const data = snapshot.connection?.data;
  if (snapshot.connection === undefined) return undefined;
  if (!isSavedConnection(data)) {
    return bad("connection part is not a connection");
  }
  reservationsOf(data.outage?.reservations);
  reservationsOf(data.reservationsForBoot);
  profilesOf(
    (data.outage?.profiles ?? []) as unknown as ChargingProfileValue[],
  );
  return data;
}

/** The slices a connection goes on with are what they say. */
function checkConnectionSlices({ registration, timers }: StationDocument) {
  const facts: unknown = registration;
  if (
    facts !== undefined &&
    (typeof facts !== "object" ||
      facts === null ||
      Object.values(facts).some((v) => v !== true && typeof v !== "string"))
  ) {
    bad("registration is not one");
  }
  if (
    timers !== undefined &&
    (typeof timers?.deadlines !== "object" ||
      timers.deadlines === null ||
      !Object.values(timers.deadlines).every((d) => Number.isFinite(d?.dueAt)))
  ) {
    bad("timers are not a document");
  }
}

/** The tariffs and costs of the file, checked. */
function tariffCostOf(
  state: TariffCostState | undefined,
): TariffCostState | undefined {
  if (state === undefined) return undefined;
  const { shown = {}, pending = [] } = state ?? { pending: null };
  if (
    typeof shown !== "object" ||
    shown === null ||
    !Object.values(shown).every((v) => typeof v?.transactionId === "string") ||
    !Array.isArray(pending) ||
    !pending.every(
      (p) =>
        typeof p?.idToken === "string" && typeof p.tariff?.content === "string",
    )
  ) {
    return bad("tariffs and costs are not a document");
  }
  return state;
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
