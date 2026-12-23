import { describe, expect, it } from "vitest";
import { Connector } from "../Connector";
import { Logger, LogLevel } from "../../../shared/Logger";
import {
  chargerTermOf,
  resolveOperatingPoint,
  vehicleTermOf,
  type OperatingPointInputs,
} from "../OperatingPoint";
import type { ExternalLimitValue } from "../ExternalLimit";

/**
 * The external-limit term of the resolver (#931,
 * docs/analyses/ems-lms-cosimulation-interop.md D3/D4). Every expected number
 * is computed by hand in the comment next to it.
 */
const EV_SETTINGS = new Connector(1, new Logger(LogLevel.ERROR)).evSettings;

function inputs(opts: {
  scheduleLimitW?: number;
  chargerW?: number;
  limits?: ExternalLimitValue[];
  currentType?: "AC" | "DC";
  efficiency?: number;
  demandW?: number;
  powerFactor?: number;
  phases?: 1 | 3;
  activePhases?: number;
  voltageV?: number;
}): OperatingPointInputs {
  const phases = opts.phases ?? 3;
  return {
    at: 0,
    charging: true,
    soc: 50,
    schedule: {
      scheduleLimitW: opts.scheduleLimitW ?? Infinity,
      activePhases: opts.activePhases ?? phases,
    },
    vehicle: vehicleTermOf({
      ...EV_SETTINGS,
      maxChargingPowerKw: 22,
      currentType: opts.currentType ?? "AC",
      voltageV: opts.voltageV ?? 230,
      phases,
      powerFactor: opts.powerFactor ?? 1,
    }),
    session: { initialSoc: 50 },
    charger: chargerTermOf(opts.chargerW, {
      conversionEfficiency: opts.efficiency,
    }),
    meter: {},
    fault: { offering: true, energyOfferSuspended: false },
    demand: { requestedW: opts.demandW ?? 11_000 },
    ...(opts.limits ? { external: { limits: opts.limits } } : {}),
  };
}

describe("external limit term (#931)", () => {
  it("no term, an empty term and an absent term resolve identically", () => {
    const base = inputs({ scheduleLimitW: 9_000 });
    const none = resolveOperatingPoint(base);
    const empty = resolveOperatingPoint({ ...base, external: { limits: [] } });
    expect(empty).toEqual(none);
    expect(none.externalCapW).toBe(Infinity);
    expect(none.boundW).toBe(9_000);
    expect(none.limitedBy).toBe("schedule");
  });

  it("9 kW profile + 6 kW external + 11 kW demand: 6 kW delivered, profile untouched", () => {
    const point = resolveOperatingPoint(
      inputs({
        scheduleLimitW: 9_000,
        limits: [{ maxPowerW: 6_000, side: "grid" }],
      }),
    );
    // AC: efficiency 1, so the grid-side 6 000 W is 6 000 W at the vehicle.
    expect(point.externalCapW).toBe(6_000);
    expect(point.boundW).toBe(6_000);
    expect(point.acceptedW).toBe(6_000);
    expect(point.offeredW).toBe(6_000);
    expect(point.accumulationCapW).toBe(6_000);
    expect(point.scheduleLimitW).toBe(9_000);
    expect(point.limitedBy).toBe("external");
    // 6 000 / (230 x 3 x 1) = 8.695652... A
    expect(point.currentA).toBeCloseTo(6_000 / 690, 9);
    expect(point.limitA).toBeCloseTo(6_000 / 690, 9);
  });

  it("the tightest of profile, hardware and external wins", () => {
    // charger 7 kW < external 8 kW < profile 9 kW: the charger binds.
    const charger = resolveOperatingPoint(
      inputs({
        scheduleLimitW: 9_000,
        chargerW: 7_000,
        limits: [{ maxPowerW: 8_000, side: "grid" }],
      }),
    );
    expect(charger.boundW).toBe(7_000);
    expect(charger.acceptedW).toBe(7_000);
    expect(charger.limitedBy).toBe("charger");

    // profile 5 kW < external 8 kW < charger 10 kW: the profile binds.
    const schedule = resolveOperatingPoint(
      inputs({
        scheduleLimitW: 5_000,
        chargerW: 10_000,
        limits: [{ maxPowerW: 8_000, side: "grid" }],
      }),
    );
    expect(schedule.boundW).toBe(5_000);
    expect(schedule.limitedBy).toBe("schedule");

    // external 4 kW < profile 5 kW < charger 10 kW: the external cap binds.
    const external = resolveOperatingPoint(
      inputs({
        scheduleLimitW: 5_000,
        chargerW: 10_000,
        limits: [{ maxPowerW: 4_000, side: "grid" }],
      }),
    );
    expect(external.boundW).toBe(4_000);
    expect(external.limitedBy).toBe("external");
  });

  it("equal caps are attributed to the schedule, then the charger", () => {
    const tieSchedule = resolveOperatingPoint(
      inputs({
        scheduleLimitW: 6_000,
        limits: [{ maxPowerW: 6_000, side: "grid" }],
      }),
    );
    expect(tieSchedule.limitedBy).toBe("schedule");
    const tieCharger = resolveOperatingPoint(
      inputs({ chargerW: 6_000, limits: [{ maxPowerW: 6_000, side: "grid" }] }),
    );
    expect(tieCharger.limitedBy).toBe("charger");
  });

  it("several sources combine by min, whatever the order", () => {
    const a: ExternalLimitValue = { maxPowerW: 7_000, side: "grid" };
    const b: ExternalLimitValue = { maxPowerW: 5_500, side: "grid" };
    const ab = resolveOperatingPoint(inputs({ limits: [a, b] }));
    const ba = resolveOperatingPoint(inputs({ limits: [b, a] }));
    expect(ab.externalCapW).toBe(5_500);
    expect(ab).toEqual(ba);
  });

  it("a demand below the external cap still binds as the vehicle", () => {
    const point = resolveOperatingPoint(
      inputs({ demandW: 3_000, limits: [{ maxPowerW: 6_000, side: "grid" }] }),
    );
    expect(point.acceptedW).toBe(3_000);
    // The EVSE still offers the external cap, not the demand.
    expect(point.offeredW).toBe(6_000);
    expect(point.limitedBy).toBe("vehicle");
  });

  it("amperes convert with the point's voltage, phases and power factor", () => {
    // 16 A x 230 V x 3 phases x 0.9 = 9 936 W
    const point = resolveOperatingPoint(
      inputs({
        powerFactor: 0.9,
        demandW: 20_000,
        limits: [{ maxCurrentA: 16, side: "grid" }],
      }),
    );
    expect(point.externalCapW).toBeCloseTo(9_936, 9);
    expect(point.acceptedW).toBeCloseTo(9_936, 9);
    // The reported current reads the limit back: 9 936 / (230 x 3 x 0.9) = 16 A.
    expect(point.currentA).toBeCloseTo(16, 9);
  });

  it("amperes use the phases the profile leaves active", () => {
    // 1 active phase of 3: 16 A x 230 V x 1 = 3 680 W
    const point = resolveOperatingPoint(
      inputs({ activePhases: 1, limits: [{ maxCurrentA: 16, side: "grid" }] }),
    );
    expect(point.externalCapW).toBeCloseTo(3_680, 9);
    expect(point.currentA).toBeCloseTo(16, 9);
  });

  it("W and A in one limit: the lower after conversion wins", () => {
    // 10 A x 230 x 3 = 6 900 W > 6 000 W
    const point = resolveOperatingPoint(
      inputs({ limits: [{ maxPowerW: 6_000, maxCurrentA: 10, side: "grid" }] }),
    );
    expect(point.externalCapW).toBe(6_000);
  });

  it("DC: a grid-side cap is applied to the input, a vehicle-side cap to the output", () => {
    const grid = resolveOperatingPoint(
      inputs({
        currentType: "DC",
        voltageV: 400,
        efficiency: 0.95,
        limits: [{ maxPowerW: 6_000, side: "grid" }],
      }),
    );
    // vehicle side: 6 000 x 0.95 = 5 700 W; grid input: 5 700 / 0.95 = 6 000 W
    expect(grid.externalCapW).toBeCloseTo(5_700, 9);
    expect(grid.acceptedW).toBeCloseTo(5_700, 9);
    expect(grid.inputW).toBeCloseTo(6_000, 9);

    const vehicle = resolveOperatingPoint(
      inputs({
        currentType: "DC",
        voltageV: 400,
        efficiency: 0.95,
        limits: [{ maxPowerW: 6_000, side: "vehicle" }],
      }),
    );
    // output 6 000 W; grid input 6 000 / 0.95 = 6 315.789... W
    expect(vehicle.acceptedW).toBe(6_000);
    expect(vehicle.inputW).toBeCloseTo(6_000 / 0.95, 9);
  });

  it("DC: a current cap applies to the DC output", () => {
    // 15 A x 400 V = 6 000 W, efficiency not applied to amperes
    const point = resolveOperatingPoint(
      inputs({
        currentType: "DC",
        voltageV: 400,
        efficiency: 0.95,
        limits: [{ maxCurrentA: 15, side: "grid" }],
      }),
    );
    expect(point.externalCapW).toBe(6_000);
    expect(point.currentA).toBeCloseTo(15, 9);
  });

  it("a zero cap stops acceptance and the offer, nothing else", () => {
    const point = resolveOperatingPoint(
      inputs({
        scheduleLimitW: 9_000,
        limits: [{ maxPowerW: 0, side: "grid" }],
      }),
    );
    expect(point.acceptedW).toBe(0);
    expect(point.offeredW).toBe(0);
    expect(point.accumulationCapW).toBe(0);
    expect(point.scheduleLimitW).toBe(9_000);
    expect(point.limitedBy).toBe("external");
  });
});
