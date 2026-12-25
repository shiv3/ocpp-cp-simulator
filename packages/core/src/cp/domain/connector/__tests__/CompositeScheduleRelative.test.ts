import { describe, expect, it } from "vitest";
import {
  buildCompositeWattsSchedule,
  resolveEffectiveLimitWatts,
} from "../ChargingScheduleResolver";
import type { ActiveChargingProfile } from "../Connector";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
} from "../../types/OcppTypes";

// While a transaction runs, a Relative profile is counted from the start of
// that transaction (1.6 §3.13.1, 2.0.1 K01: Relative starts at the start of the
// transaction), the same start the enforced limit uses: the first period of a
// composite equals the limit in force.

const TX_START = new Date("2026-01-01T00:00:00Z");
const at = (seconds: number) => new Date(TX_START.getTime() + seconds * 1000);

function profile(over: Partial<ActiveChargingProfile> = {}) {
  return {
    chargingProfileId: 1,
    connectorId: 1,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.TxProfile,
    chargingProfileKind: ChargingProfileKindType.Relative,
    chargingRateUnit: ChargingRateUnitType.W,
    chargingSchedulePeriods: [
      { startPeriod: 0, limit: 9000 },
      { startPeriod: 600, limit: 6000 },
      { startPeriod: 1800, limit: 3000 },
    ],
    ...over,
  } as ActiveChargingProfile;
}

const kinds = {
  TxProfile: ChargingProfilePurposeType.TxProfile,
  TxDefaultProfile: ChargingProfilePurposeType.TxDefaultProfile,
};

describe("the composite of a Relative profile during a transaction", () => {
  for (const [name, purpose] of Object.entries(kinds)) {
    it(`${name}: its first period equals the limit in force, at any time of the transaction`, () => {
      const tx = profile({ chargingProfilePurpose: purpose });
      for (const elapsed of [0, 300, 600, 1200, 1800, 5000]) {
        const now = at(elapsed);
        const inForce = resolveEffectiveLimitWatts(tx, null, TX_START, now);
        const composite = buildCompositeWattsSchedule(
          {
            txProfile: tx,
            chargePointMaxProfile: null,
            transactionStart: TX_START,
          },
          now,
          3600,
        );
        expect(composite[0]!.startPeriod).toBe(0);
        expect(composite[0]!.watts).toBe(inForce.watts);
      }
    });
  }

  it("shifts the later periods to the time left until they begin", () => {
    const composite = buildCompositeWattsSchedule(
      {
        txProfile: profile(),
        chargePointMaxProfile: null,
        transactionStart: TX_START,
      },
      at(900),
      3600,
    );
    expect(composite.map((p) => [p.startPeriod, p.watts])).toEqual([
      [0, 6000],
      [900, 3000],
    ]);
  });

  it("ends where the duration has run out since the start", () => {
    const tx = profile({ duration: 1200 });
    const composite = buildCompositeWattsSchedule(
      {
        txProfile: tx,
        chargePointMaxProfile: null,
        transactionStart: TX_START,
      },
      at(900),
      3600,
    );
    // 300 s of the schedule are left; after that nothing is capped.
    expect(composite.map((p) => [p.startPeriod, p.watts])).toEqual([
      [0, 6000],
      [300, Infinity],
    ]);
  });

  it("a ChargePointMaxProfile that is Relative counts from the same start", () => {
    const cap = profile({
      chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
      chargingSchedulePeriods: [
        { startPeriod: 0, limit: 8000 },
        { startPeriod: 1000, limit: 2000 },
      ],
    });
    const now = at(1500);
    const inForce = resolveEffectiveLimitWatts(null, cap, TX_START, now);
    const composite = buildCompositeWattsSchedule(
      {
        txProfile: null,
        chargePointMaxProfile: cap,
        transactionStart: TX_START,
      },
      now,
      3600,
    );
    expect(composite[0]!.watts).toBe(inForce.watts);
  });

  it("without a transaction the answer is today's: counted from the request", () => {
    const now = at(900);
    const composite = buildCompositeWattsSchedule(
      { txProfile: profile(), chargePointMaxProfile: null },
      now,
      3600,
    );
    expect(composite.map((p) => [p.startPeriod, p.watts])).toEqual([
      [0, 9000],
      [600, 6000],
      [1800, 3000],
    ]);
  });
});
