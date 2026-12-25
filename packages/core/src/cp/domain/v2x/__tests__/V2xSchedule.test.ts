import { describe, expect, it } from "vitest";
import type { ActiveChargingProfile } from "../../connector/ConnectorEvents";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
} from "../../types/OcppTypes";
import {
  bidirectionalCapabilityProblem,
  importLimitOf,
  resolveV2x,
  vehicleBidirectionalOf,
  type V2xPeriodTerm,
} from "../V2xSchedule";

const START = new Date("2026-06-01T12:00:00Z");
const at = (seconds: number) => new Date(START.getTime() + seconds * 1000);

function profile(
  terms: Array<[number, V2xPeriodTerm | undefined]>,
  unit = ChargingRateUnitType.W,
): ActiveChargingProfile {
  return {
    chargingProfileId: 9,
    connectorId: 1,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.TxProfile,
    chargingProfileKind: ChargingProfileKindType.Relative,
    chargingRateUnit: unit,
    chargingSchedulePeriods: terms.map(([startPeriod, v2x]) => ({
      startPeriod,
      limit: v2x ? importLimitOf(v2x) : 7_000,
      ...(v2x && { v2x }),
    })),
  };
}

describe("importLimitOf (#1159)", () => {
  it.each<[V2xPeriodTerm, number]>([
    [{ operationMode: "ChargingOnly", limit: 6_000 }, 6_000],
    [{ operationMode: "CentralSetpoint", setpoint: 4_000 }, 4_000],
    // V2X.03: a charging setpoint is capped by the limit.
    [
      { operationMode: "CentralSetpoint", setpoint: 4_000, limit: 3_000 },
      3_000,
    ],
    [{ operationMode: "CentralSetpoint", setpoint: -4_000, limit: 3_000 }, 0],
    [{ operationMode: "CentralFrequency", setpoint: 0 }, 0],
    [{ operationMode: "Idle" }, 0],
  ])("%o imports at most %d", (term, expected) => {
    expect(importLimitOf(term)).toBe(expected);
  });
});

describe("resolveV2x (#1159)", () => {
  it("is null without a profile, outside a transaction and on a classic period", () => {
    const p = profile([[0, undefined]]);
    expect(resolveV2x(null, START, at(1))).toBeNull();
    expect(resolveV2x(p, null, at(1))).toBeNull();
    expect(resolveV2x(p, START, at(1))).toBeNull();
  });

  it("reads the period that is active and caps the setpoint (V2X.03, V2X.04)", () => {
    const p = profile([
      [0, { operationMode: "CentralSetpoint", setpoint: 5_000, limit: 4_000 }],
      [
        60,
        {
          operationMode: "CentralSetpoint",
          setpoint: -5_000,
          dischargeLimit: -2_500,
        },
      ],
      [120, { operationMode: "Idle" }],
      [180, { operationMode: "ChargingOnly", limit: 6_000 }],
    ]);
    expect(resolveV2x(p, START, at(59))).toEqual({
      operationMode: "CentralSetpoint",
      setpointW: 4_000,
      dischargeRequestW: 0,
      profileId: 9,
    });
    expect(resolveV2x(p, START, at(60))).toEqual({
      operationMode: "CentralSetpoint",
      setpointW: -2_500,
      dischargeRequestW: 2_500,
      profileId: 9,
    });
    expect(resolveV2x(p, START, at(120))).toEqual({
      operationMode: "Idle",
      setpointW: 0,
      dischargeRequestW: 0,
      profileId: 9,
    });
    expect(resolveV2x(p, START, at(180))).toEqual({
      operationMode: "ChargingOnly",
      setpointW: null,
      dischargeRequestW: 0,
      profileId: 9,
    });
  });

  it("converts an ampere setpoint like an ampere limit", () => {
    const p = profile(
      [[0, { operationMode: "CentralSetpoint", setpoint: -10 }]],
      ChargingRateUnitType.A,
    );
    // No electrical model: 10 A x 230 V x 3 phases.
    expect(resolveV2x(p, START, at(1))?.setpointW).toBe(-6_900);
    // A declared single-phase 230 V model: 10 A x 230 V.
    expect(
      resolveV2x(p, START, at(1), {
        currentType: "AC",
        phases: 1,
        voltageV: 230,
      })?.dischargeRequestW,
    ).toBe(2_300);
  });
});

describe("capability validation (#1159)", () => {
  it("accepts a positive discharge power and a list of control types", () => {
    expect(
      bidirectionalCapabilityProblem({
        maxDischargePowerW: 5_000,
        derControls: ["VoltWatt"],
      }),
    ).toBeNull();
    expect(bidirectionalCapabilityProblem({ maxDischargePowerW: 0 })).toMatch(
      /positive number of watts/,
    );
    expect(
      bidirectionalCapabilityProblem({
        maxDischargePowerW: 1,
        derControls: "VoltWatt",
      }),
    ).toMatch(/array of strings/);
    expect(bidirectionalCapabilityProblem(true)).toMatch(/must be an object/);
  });

  it("reads the vehicle's discharge side, the floor clamped to 0..100", () => {
    expect(vehicleBidirectionalOf(undefined)).toBeNull();
    expect(vehicleBidirectionalOf({})).toBeNull();
    expect(
      vehicleBidirectionalOf({ bidirectional: { maxDischargePowerKw: 0 } }),
    ).toBeNull();
    expect(
      vehicleBidirectionalOf({ bidirectional: { maxDischargePowerKw: 7.4 } }),
    ).toEqual({ maxW: 7_400, minSocPercent: 0 });
    expect(
      vehicleBidirectionalOf({
        bidirectional: { maxDischargePowerKw: 7.4, minSocPercent: 130 },
      }),
    ).toEqual({ maxW: 7_400, minSocPercent: 100 });
  });
});
