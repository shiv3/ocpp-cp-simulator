import type {
  VehicleBehaviorPolicy,
  VehicleBehaviorSpec,
  VehicleObservation,
  VehicleProfile,
  VehicleSessionState,
} from "./contracts";
import {
  evaluateVehicleBehavior,
  plannedStartAt,
  resolveIntent,
} from "./evaluate";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/**
 * How long the demand of {@link evaluateVehicleBehavior} stays as it is, for a
 * host that computes many seconds of a session at once instead of asking every
 * second. Only two things move a demand: the clock, which cannot do so before
 * {@link until}, and the energy of the session, which ends it at
 * {@link endsAtWh} or {@link endsAtSoc}.
 */
export interface DemandOutlook {
  /** The requested power in watts, 0 while the vehicle is not ready. */
  readonly requestedW: number;
  /** The first instant (epoch ms) the clock may change the demand. */
  readonly until: number;
  /** Delivered energy that meets the objective and ends the demand. */
  readonly endsAtWh?: number;
  /** State of charge that meets the objective and ends the demand. */
  readonly endsAtSoc?: number;
}

/** The outlook at `now`; the arguments of {@link evaluateVehicleBehavior}. */
export function demandOutlook(
  spec: VehicleBehaviorSpec,
  profile: VehicleProfile,
  state: VehicleSessionState,
  observation: VehicleObservation,
  now: number,
): DemandOutlook {
  const { demand } = evaluateVehicleBehavior(
    spec,
    profile,
    state,
    observation,
    now,
  );
  const requestedW = demand.readyToCharge ? demand.requestedPowerW : 0;
  const intent = resolveIntent(spec.intent, state);
  // `immediate` reports its objective and goes on asking.
  const ends = spec.policy.type !== "immediate";
  let until = Infinity;
  const boundaries = [
    ...(ends && intent?.departureAt !== undefined ? [intent.departureAt] : []),
    ...gateBoundaries(spec.policy, state.startedAt, now),
    // The plan opens the gate; once energy has flowed it stays open.
    ...(spec.policy.type === "departure-planned" &&
    !(observation.deliveredWh > 0)
      ? [plannedStartAt(spec.policy, { profile, intent, observation }) ?? now]
      : []),
  ];
  for (const at of boundaries) {
    // The instant a boundary falls due is a whole millisecond.
    const due = Math.ceil(at);
    if (due > now && due < until) until = due;
  }
  return {
    requestedW,
    until,
    ...(ends &&
      intent?.requestedEnergyWh !== undefined && {
        endsAtWh: intent.requestedEnergyWh,
      }),
    ...(ends &&
      intent?.targetSoc !== undefined && { endsAtSoc: intent.targetSoc }),
  };
}

/** Instants the clock may open or close the gate of `policy` at. */
function gateBoundaries(
  policy: VehicleBehaviorPolicy,
  startedAt: number,
  now: number,
): number[] {
  switch (policy.type) {
    case "delayed":
      return [startedAt + policy.delayMs];
    case "manual-suspend":
      return policy.pauses.flatMap((p) => [
        startedAt + p.afterMs,
        startedAt + p.afterMs + p.durationMs,
      ]);
    case "demand-steps":
      return policy.steps.map((s) => startedAt + s.afterMs);
    case "scheduled-window": {
      const offset = (policy.utcOffsetMinutes ?? 0) * MS_PER_MINUTE;
      const midnight =
        Math.floor((now + offset) / MS_PER_DAY) * MS_PER_DAY - offset;
      // Of this day and the next: the next edge after now is one of them.
      return policy.windows
        .flatMap((w) => [w.startMinute, w.endMinute])
        .flatMap((minute) => [
          midnight + minute * MS_PER_MINUTE,
          midnight + MS_PER_DAY + minute * MS_PER_MINUTE,
        ]);
    }
    default:
      return [];
  }
}
