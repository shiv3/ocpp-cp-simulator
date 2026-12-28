import { describe, expect, it } from "vitest";
import type {
  ChargingIntent,
  VehicleBehaviorPolicy,
  VehicleBehaviorSpec,
  VehicleObservation,
  VehicleProfile,
} from "../contracts";
import { evaluateVehicleBehavior, startVehicleSession } from "../evaluate";
import { demandOutlook } from "../outlook";

// The outlook claims what evaluateVehicleBehavior will say later. So ask it
// later: at drawn instants and energies the claim covers, and at its ends.

const NOON = Date.UTC(2030, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;

function draws(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return state / 0x80000000;
  };
  const int = (lo: number, hi: number): number =>
    lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)];
  return { next, int, pick };
}

function session(seed: number) {
  const { next, int, pick } = draws(seed);
  const maybe = <T>(value: T): T | undefined =>
    next() < 0.6 ? value : undefined;
  const policy = pick<() => VehicleBehaviorPolicy>([
    () => ({ type: "immediate" }),
    () => ({ type: "target-soc" }),
    () => ({ type: "delayed", delayMs: int(0, HOUR) }),
    () => ({
      type: "scheduled-window",
      windows: Array.from({ length: int(1, 3) }, () => ({
        startMinute: int(0, 1440),
        endMinute: int(0, 1440),
      })),
      utcOffsetMinutes: maybe(int(-720, 720)),
    }),
    () => ({
      type: "manual-suspend",
      pauses: Array.from({ length: int(0, 3) }, () => ({
        afterMs: int(0, HOUR),
        durationMs: int(0, HOUR),
      })),
    }),
    () => ({
      type: "demand-steps",
      steps: Array.from({ length: int(0, 4) }, () => ({
        afterMs: int(0, HOUR),
        maxPowerW: pick([null, int(0, 50_000)]),
      })),
    }),
    () => ({
      type: "departure-planned",
      marginMs: maybe(int(0, HOUR)),
      assumedPowerW: maybe(int(1_000, 90_000)),
    }),
  ])();
  const intent: ChargingIntent = {
    targetSoc: maybe(int(30, 100)),
    requestedEnergyWh: maybe(int(1, 40_000)),
    departureAt: maybe(NOON + int(-HOUR, 4 * HOUR)),
    departureAfterMs: maybe(int(0, 4 * HOUR)),
  };
  const spec: VehicleBehaviorSpec = {
    policy,
    ...(next() < 0.8 ? { intent } : {}),
    stopWhenDone: next() < 0.5,
  };
  const profile: VehicleProfile = {
    maxPowerW: maybe(int(3_000, 150_000)),
    batteryCapacityWh: maybe(int(20_000, 90_000)),
  };
  const observation: VehicleObservation = {
    soc: next() < 0.8 ? int(0, 95) : null,
    deliveredWh: next() < 0.5 ? 0 : int(1, 30_000),
  };
  const now = NOON + int(0, 2 * HOUR);
  const state = startVehicleSession(now - int(0, HOUR));
  return { spec, profile, observation, now, state, next, int };
}

describe("demandOutlook", () => {
  it("holds until the instant and the energy it names", () => {
    let limited = 0;
    for (let seed = 1; seed <= 4_000; seed++) {
      const s = session(seed);
      const outlook = demandOutlook(
        s.spec,
        s.profile,
        s.state,
        s.observation,
        s.now,
      );
      const asks = (at: number, seen: VehicleObservation): number => {
        const { demand } = evaluateVehicleBehavior(
          s.spec,
          s.profile,
          s.state,
          seen,
          at,
        );
        return demand.readyToCharge ? demand.requestedPowerW : 0;
      };
      expect(asks(s.now, s.observation)).toBe(outlook.requestedW);
      const { until, endsAtWh = Infinity, endsAtSoc = Infinity } = outlook;
      expect(until).toBeGreaterThan(s.now);
      const last = Math.min(until - 1, s.now + 48 * HOUR);
      for (const at of [last, s.now + s.int(0, last - s.now)]) {
        // Energy moves only when the vehicle asks for some.
        const more = outlook.requestedW > 0 ? s.int(0, 20_000) : 0;
        const seen = {
          deliveredWh: s.observation.deliveredWh + more,
          soc:
            s.observation.soc === null
              ? null
              : Math.min(100, s.observation.soc + more / 1_000),
        };
        const ended =
          seen.deliveredWh >= endsAtWh ||
          (seen.soc !== null && seen.soc >= endsAtSoc);
        expect({ seed, at, asks: asks(at, seen) }).toEqual({
          seed,
          at,
          asks: ended ? 0 : outlook.requestedW,
        });
      }
      if (until !== Infinity) limited++;
    }
    expect(limited).toBeGreaterThan(1_000);
  });

  it("does not wait for a plan that has begun to deliver", () => {
    const outlook = demandOutlook(
      {
        policy: { type: "departure-planned" },
        intent: { requestedEnergyWh: 10_000, departureAt: NOON + HOUR },
      },
      { maxPowerW: 11_000 },
      startVehicleSession(NOON),
      { soc: null, deliveredWh: 1 },
      NOON,
    );
    expect(outlook).toEqual({
      requestedW: 11_000,
      until: NOON + HOUR,
      endsAtWh: 10_000,
    });
  });
});
