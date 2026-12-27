import { describe, expect, it } from "vitest";
import type { ActiveChargingProfile } from "../Connector";
import {
  isScheduleInEffect,
  resolveScheduleLimitWatts,
  schedulesSteadyUntil,
} from "../ChargingScheduleResolver";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  RecurrencyKindType,
} from "../../types/OcppTypes";

const START = Date.UTC(2030, 0, 7, 12, 0, 0);
const DAY = 86_400_000;

function draws(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return state / 0x80000000;
  };
  return (lo: number, hi: number): number =>
    lo + Math.floor(next() * (hi - lo + 1));
}

function drawnProfile(
  int: (lo: number, hi: number) => number,
): ActiveChargingProfile {
  const kind = [
    ChargingProfileKindType.Relative,
    ChargingProfileKindType.Absolute,
    ChargingProfileKindType.Recurring,
  ][int(0, 2)];
  const instant = () => new Date(START + int(-2 * DAY, 2 * DAY)).toISOString();
  const starts = [0, int(1, 40_000), int(40_001, 80_000)];
  return {
    chargingProfileId: 1,
    connectorId: 1,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.TxDefaultProfile,
    chargingProfileKind: kind,
    ...(kind === ChargingProfileKindType.Recurring && {
      recurrencyKind:
        int(0, 1) === 0 ? RecurrencyKindType.Daily : RecurrencyKindType.Weekly,
    }),
    ...((kind !== ChargingProfileKindType.Relative || int(0, 1) === 0) && {
      startSchedule: instant(),
    }),
    ...(int(0, 2) === 0 && { validFrom: instant() }),
    ...(int(0, 2) === 0 && { validTo: instant() }),
    ...(int(0, 2) === 0 && { duration: int(1, 90_000) }),
    chargingRateUnit: ChargingRateUnitType.W,
    chargingSchedulePeriods: starts.map((startPeriod, i) => ({
      startPeriod,
      limit: 1_000 * (i + 1),
    })),
  };
}

describe("schedulesSteadyUntil", () => {
  it("names no instant after which a limit has already changed", () => {
    const transaction = new Date(START);
    const allowed = (p: ActiveChargingProfile, ms: number): string => {
      const now = new Date(ms);
      const valid =
        !(p.validFrom && new Date(p.validFrom) > now) &&
        !(p.validTo && new Date(p.validTo) <= now) &&
        isScheduleInEffect(p, transaction, now);
      return valid
        ? String(resolveScheduleLimitWatts(p, transaction, now).watts)
        : "not in effect";
    };
    let moved = 0;
    for (let seed = 1; seed <= 3_000; seed++) {
      const int = draws(seed);
      const profile = drawnProfile(int);
      let now = START + int(0, DAY);
      // From one named instant to the next: nothing changes in between.
      for (let hop = 0; hop < 6; hop++) {
        const until = schedulesSteadyUntil([profile], transaction, now);
        expect(until).toBeGreaterThan(now);
        const last = Math.min(until - 1, now + 8 * DAY);
        const before = allowed(profile, now);
        for (const at of [now + int(0, last - now), last]) {
          expect({ seed, at, allowed: allowed(profile, at) }).toEqual({
            seed,
            at,
            allowed: before,
          });
        }
        if (until === Infinity) break;
        if (allowed(profile, until) !== before) moved++;
        now = until;
      }
    }
    expect(moved).toBeGreaterThan(1_000);
  });

  it("is never without a profile", () => {
    expect(schedulesSteadyUntil([], new Date(START), START)).toBe(Infinity);
  });
});
