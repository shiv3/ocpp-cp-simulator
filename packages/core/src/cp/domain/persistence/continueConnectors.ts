import { nextPeriodicDue } from "../../../station-kernel/timers";
import type { ChargePoint } from "../charge-point/ChargePoint";
import type { RestorePlan, RestoreReport } from "./restoreSnapshot";

/** The name in `notRestored` for the vehicle at a connector. */
export const VEHICLE_NOT_RESTORED = "connectors.vehicle";

/**
 * The second half of a restore that keeps the open sessions: what no row
 * holds, put into the station built over the restored rows. The vehicle at each
 * connector comes back with its plug-in time, a running transaction is sampled
 * when it was due, and its register goes on from the fraction of a watt-hour it
 * had reached. Nothing is done for a restore that dropped the sessions.
 *
 * Returns the report of the restore as it is after this. A snapshot of an
 * older build does not hold the vehicle; the report then goes on naming it.
 */
export function continueConnectors(
  station: Pick<ChargePoint, "getConnector" | "clock" | "timers">,
  plan: RestorePlan,
): RestoreReport {
  if (!plan.live) return plan.report;
  let vehicles = true;
  for (const [id, live] of plan.live) {
    station.getConnector(id)?.liveState.resume(live);
    if (!live.vehicle) vehicles = false;
  }
  // In the order they were set in: two samples due at the same instant leave
  // in that order.
  const deadlines = Object.entries(
    plan.snapshot.station.timers?.deadlines ?? {},
  ).sort(([, a], [, b]) => a.seq - b.seq);
  const now = station.clock.now();
  for (const [name, { dueAt, periodMs }] of deadlines) {
    if (!name.startsWith("meterSampling:") || periodMs === undefined) continue;
    const due = dueAt > now ? dueAt : nextPeriodicDue(dueAt, periodMs, now);
    // More than a period ahead: this clock is behind the one of the snapshot.
    if (due - now <= periodMs) station.timers.moveEvery(name, due, periodMs);
  }
  return {
    ...plan.report,
    notRestored: plan.report.notRestored.filter(
      (name) => !vehicles || name !== VEHICLE_NOT_RESTORED,
    ),
  };
}
