import {
  nextPeriodicDue,
  type TimersState,
} from "../../../station-kernel/timers";
import { connectorsHeldWith } from "../topology/evseConnectors";
import type { Reservation } from "../reservation/Reservation";
import type { ActiveChargingProfile } from "../connector/Connector";
import type { ChargePoint } from "../charge-point/ChargePoint";
import {
  vehicleSyncOf,
  vehicleTickOf,
} from "../charge-point/VehicleBehaviorDriver";
import type {
  LiveConnectorState,
  SessionSeconds,
} from "../connector/ConnectorLiveState";
import type { RestorePlan, RestoreReport } from "./restoreSnapshot";

/** The name in `notRestored` for the vehicle at a connector. */
export const VEHICLE_NOT_RESTORED = "connectors.vehicle";

const SECOND_MS = 1000;

/**
 * The seconds a connector goes on with. A build that ran a timer for each
 * second kept them as deadlines. `undefined` for a file without the vehicle (an
 * older build), and on a clock that is behind the one of the snapshot: they
 * then begin with the restore.
 */
function secondsOf(
  id: number,
  live: LiveConnectorState,
  deadlines: TimersState["deadlines"],
  now: number,
): SessionSeconds | undefined {
  if (!live.vehicle) return undefined;
  const register = deadlines[`importTick:${id}`];
  const vehicle = deadlines[vehicleTickOf(id)];
  const seconds = live.seconds ?? {
    ...(register?.periodMs === SECOND_MS && { register: register.dueAt }),
    ...(vehicle?.periodMs === SECOND_MS && {
      vehicle: vehicle.dueAt,
      vehicleFirst: register !== undefined && vehicle.seq < register.seq,
    }),
  };
  const ahead = Math.max(seconds.register ?? now, seconds.vehicle ?? now) - now;
  return ahead > SECOND_MS ? undefined : seconds;
}

/**
 * The second half of a restore that keeps the open sessions: what no row
 * holds, put into the station built over the restored rows. The vehicle at each
 * connector comes back with its plug-in time, a running transaction is sampled
 * when it was due, and its register goes on from the fraction of a watt-hour it
 * had reached. The seconds of the vehicle and of the register keep their phase,
 * and at one instant their order. Nothing is done for a restore that dropped the
 * sessions.
 *
 * Returns the report of the restore as it is after this. A snapshot of an
 * older build does not hold the vehicle; the report then goes on naming it.
 */
export function continueConnectors(
  station: Pick<
    ChargePoint,
    | "getConnector"
    | "clock"
    | "timers"
    | "reservationManager"
    | "applyChargingProfile"
    | "nowDate"
    | "topology"
    | "ocppVersion"
    | "continuation"
    | "connectorWiring"
  >,
  plan: RestorePlan,
): RestoreReport {
  const report = continueLive(station, plan);
  const put = putBackSlices(station, plan);
  // Last: a connection that was open is lost now, with what is in place.
  put.names.push(...goOnWithConnection(station, plan));
  return put.names.length === 0
    ? report
    : {
        ...report,
        notRestored: report.notRestored.filter(
          (name) => !put.names.includes(name),
        ),
        lapsedReservations: put.lapsedReservations,
        droppedProfiles: put.droppedProfiles,
      };
}

/** The reservations and the charging profiles the restore was asked to keep,
 *  put into the station that runs over the restored rows. A reservation that
 *  has lapsed by the station's clock is gone, and ends as it would after a
 *  connection loss (the connector is reported Available); a profile that is
 *  over is not installed. A `TxProfile` belongs to its transaction: it comes
 *  back only on a connector (on 2.x, an EVSE) whose open session was restored,
 *  never to meet an unrelated later transaction. Returns the names it put
 *  back and how many reservations and profiles were left out. */
function putBackSlices(
  station: Pick<
    ChargePoint,
    | "reservationManager"
    | "applyChargingProfile"
    | "nowDate"
    | "getConnector"
    | "topology"
    | "ocppVersion"
  >,
  plan: RestorePlan,
): { names: string[]; lapsedReservations: number; droppedProfiles: number } {
  const put: string[] = [];
  let lapsedReservations = 0;
  let droppedProfiles = 0;
  if (plan.reservations) {
    const reservations: Reservation[] = plan.reservations.map((r) => ({
      reservationId: r.reservationId,
      connectorId: r.connectorId,
      ...(r.connectorType !== undefined && { connectorType: r.connectorType }),
      expiryDate: new Date(r.expiresAt),
      idTag: r.idTag,
      parentIdTag: r.parentIdTag,
      createdAt: new Date(r.createdAt),
    }));
    const { lapsed } = station.reservationManager.restore(reservations);
    station.reservationManager.expireLapsed(lapsed);
    lapsedReservations = lapsed.length;
    // Those an outage holds come back with the connection.
    if (!heldByOutage(plan, "reservations")) put.push("reservations");
  }
  if (plan.profiles) {
    const now = station.nowDate();
    for (const profile of plan.profiles) {
      const over = profile.validTo && new Date(profile.validTo) <= now;
      const orphan =
        profile.chargingProfilePurpose === "TxProfile" &&
        !connectorsHeldWith(station, profile.connectorId).some(
          (c) => c.transaction && !c.transaction.stopTime,
        );
      if (over || orphan) {
        droppedProfiles++;
        continue;
      }
      station.applyChargingProfile(
        profile as unknown as ActiveChargingProfile,
        "SetChargingProfile",
      );
    }
    if (!heldByOutage(plan, "profiles")) put.push("chargingProfiles");
  }
  return { names: put, lapsedReservations, droppedProfiles };
}

/** The connection the restore was asked to go on with. Returns what is back
 *  with it. */
function goOnWithConnection(
  station: Pick<ChargePoint, "continuation">,
  { connection, reservations, profiles, snapshot }: RestorePlan,
): string[] {
  if (!connection) return [];
  const { station: document } = snapshot;
  // Without power there is none, and the power is not restored.
  if (document.power?.loss || !station.continuation.powered) return [];
  station.continuation.resumeConnection(connection, document, {
    reservations: reservations !== undefined,
    profiles: profiles !== undefined,
  });
  return ["connection", "registration"];
}

/** The file has reservations or profiles that only the connection brings back,
 *  and the restore was not asked for it. */
const heldByOutage = (
  { heldInOutage, connection }: RestorePlan,
  what: "reservations" | "profiles",
): boolean => connection === undefined && heldInOutage[what];

function continueLive(
  station: Pick<
    ChargePoint,
    "getConnector" | "clock" | "timers" | "continuation" | "connectorWiring"
  >,
  plan: RestorePlan,
): RestoreReport {
  if (!plan.live) return plan.report;
  if (plan.tariffCost) station.continuation.restoreTariffCost(plan.tariffCost);
  // The rows hold what each connector will be, not which level said so: the
  // file names the connector's own change that waits for its session.
  const waiting = plan.snapshot.station.availability?.scheduled ?? {};
  for (const [id, to] of Object.entries(waiting)) {
    const connectorId = Number(id);
    if (!station.getConnector(connectorId)?.hasRunningTransaction) continue;
    station.connectorWiring.levels.change({
      level: "scheduled",
      connectorId,
      to,
    });
  }
  const saved = plan.snapshot.station.timers?.deadlines ?? {};
  const now = station.clock.now();
  // In the order they were set in: two samples due at the same instant leave
  // in that order.
  const deadlines = Object.entries(saved).sort(([, a], [, b]) => a.seq - b.seq);
  for (const [name, { dueAt, periodMs }] of deadlines) {
    if (!name.startsWith("meterSampling:") || periodMs === undefined) continue;
    const due = dueAt > now ? dueAt : nextPeriodicDue(dueAt, periodMs, now);
    // More than a period ahead: this clock is behind the one of the snapshot.
    if (due - now <= periodMs) station.timers.moveEvery(name, due, periodMs);
  }
  let vehicles = true;
  for (const [id, live] of plan.live) {
    station
      .getConnector(id)
      ?.liveState.resume(
        { ...live, seconds: secondsOf(id, live, saved, now) },
        vehicleSyncOf(id) in saved,
      );
    if (!live.vehicle) vehicles = false;
  }
  return {
    ...plan.report,
    notRestored: plan.report.notRestored.filter(
      (name) =>
        name !== "tariffCost" && (!vehicles || name !== VEHICLE_NOT_RESTORED),
    ),
  };
}
