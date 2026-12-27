import {
  nextPeriodicDue,
  type TimersState,
} from "../../../station-kernel/timers";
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
  station: Pick<ChargePoint, "getConnector" | "clock" | "timers">,
  plan: RestorePlan,
): RestoreReport {
  if (!plan.live) return plan.report;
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
      (name) => !vehicles || name !== VEHICLE_NOT_RESTORED,
    ),
  };
}
