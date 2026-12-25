import { describe, expect, it } from "vitest";
import {
  acceptedPowerW,
  estimateChargeDurationMs,
  normalizeChargingCurve,
  powerFractionAtSoc,
  type ChargingCurvePoint,
} from "../curve";

const HOUR = 3_600_000;
// DC car: 50 kW flat to 80 %, then linear down to 20 % of it (10 kW) at 100 %.
const taper: ChargingCurvePoint[] = [
  { socPercent: 0, powerFraction: 1 },
  { socPercent: 80, powerFraction: 1 },
  { socPercent: 100, powerFraction: 0.2 },
];
const dc = { maxPowerW: 50_000, batteryCapacityWh: 50_000, curve: taper };

describe("acceptedPowerW", () => {
  it("scales the ceiling by the curve", () => {
    expect(acceptedPowerW(50_000, taper, 50)).toBe(50_000);
    // 90 %: 1 + (10 / 20) x (0.2 - 1) = 0.6
    expect(acceptedPowerW(50_000, taper, 90)).toBeCloseTo(30_000, 9);
    expect(acceptedPowerW(50_000, taper, 100)).toBeCloseTo(10_000, 9);
  });
  it("is flat without a curve and unbounded without a ceiling", () => {
    expect(acceptedPowerW(11_000, undefined, 99)).toBe(11_000);
    expect(acceptedPowerW(11_000, [], 99)).toBe(11_000);
    expect(acceptedPowerW(undefined, taper, 90)).toBe(Infinity);
  });
  it("is the moved curve: normalisation and steps unchanged", () => {
    const step = normalizeChargingCurve([
      { socPercent: 100, powerFraction: 0 },
      { socPercent: 0, powerFraction: 1 },
      { socPercent: 50, powerFraction: 1 },
      { socPercent: 50, powerFraction: 0 },
      null,
      { socPercent: 120, powerFraction: 1 },
    ]);
    expect(step.map((p) => p.socPercent)).toEqual([0, 50, 50, 100]);
    expect(powerFractionAtSoc(step, 50)).toBe(0);
    expect(powerFractionAtSoc(step, 49)).toBe(1);
  });
});

describe("estimateChargeDurationMs (hand-computed)", () => {
  it("flat: 60 kWh 20 -> 80 % at 11 kW is 36 kWh / 11 kW", () => {
    const ms = estimateChargeDurationMs({
      maxPowerW: 11_000,
      batteryCapacityWh: 60_000,
      supplyPowerW: Infinity,
      fromSoc: 20,
      toSoc: 80,
    });
    expect(ms).toBeCloseTo((36_000 / 11_000) * HOUR, 3); // 3 h 16 min 21.818 s
  });

  it("flat with a lower supply: 36 kWh / 7.4 kW", () => {
    const ms = estimateChargeDurationMs({
      maxPowerW: 11_000,
      batteryCapacityWh: 60_000,
      supplyPowerW: 7_400,
      fromSoc: 20,
      toSoc: 80,
    });
    expect(ms).toBeCloseTo((36_000 / 7_400) * HOUR, 3);
  });

  it("taper: flat 20 -> 80 % then 50 -> 30 kW over 80 -> 90 %", () => {
    // 20 -> 80: 30 kWh / 50 kW = 0.6 h.
    // 80 -> 90: 5 kWh, power linear 50 -> 30 kW:
    //   5000 x ln(30/50) / (30000 - 50000) = 0.127706406 h.
    const ms = estimateChargeDurationMs({
      ...dc,
      supplyPowerW: Infinity,
      fromSoc: 20,
      toSoc: 90,
    });
    const hours = 0.6 + (5_000 * Math.log(30 / 50)) / (30_000 - 50_000);
    expect(hours).toBeCloseTo(0.727706406, 8);
    expect(ms).toBeCloseTo(hours * HOUR, 3);
  });

  it("taper under a supply cap: the cap binds until the curve falls below it", () => {
    // 40 kW cap meets the taper at f = 0.8, i.e. 85 %.
    // 20 -> 85: 32.5 kWh / 40 kW = 0.8125 h.
    // 85 -> 90: 2.5 kWh, 40 -> 30 kW: 2500 x ln(30/40) / (30000 - 40000).
    const ms = estimateChargeDurationMs({
      ...dc,
      supplyPowerW: 40_000,
      fromSoc: 20,
      toSoc: 90,
    });
    const hours = 0.8125 + (2_500 * Math.log(30 / 40)) / (30_000 - 40_000);
    expect(hours).toBeCloseTo(0.884420518, 8);
    expect(ms).toBeCloseTo(hours * HOUR, 3);
  });

  it("a curve that steps to zero never reaches a target beyond the step", () => {
    const step = normalizeChargingCurve([
      { socPercent: 0, powerFraction: 1 },
      { socPercent: 50, powerFraction: 1 },
      { socPercent: 50, powerFraction: 0 },
      { socPercent: 100, powerFraction: 0 },
    ]);
    const base = {
      maxPowerW: 50_000,
      batteryCapacityWh: 50_000,
      curve: step,
      supplyPowerW: Infinity,
      fromSoc: 20,
    };
    // Up to the step: 15 kWh / 50 kW = 0.3 h.
    expect(estimateChargeDurationMs({ ...base, toSoc: 50 })).toBeCloseTo(
      0.3 * HOUR,
      3,
    );
    expect(estimateChargeDurationMs({ ...base, toSoc: 60 })).toBe(Infinity);
  });

  it("is 0 for a reached target and Infinity without power or battery", () => {
    const base = {
      maxPowerW: 11_000,
      batteryCapacityWh: 60_000,
      supplyPowerW: 11_000,
      fromSoc: 80,
      toSoc: 80,
    };
    expect(estimateChargeDurationMs(base)).toBe(0);
    expect(estimateChargeDurationMs({ ...base, toSoc: 70 })).toBe(0);
    expect(
      estimateChargeDurationMs({ ...base, toSoc: 90, supplyPowerW: 0 }),
    ).toBe(Infinity);
    expect(
      estimateChargeDurationMs({ ...base, toSoc: 90, batteryCapacityWh: 0 }),
    ).toBe(Infinity);
  });
});
