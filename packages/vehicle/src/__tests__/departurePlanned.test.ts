import { describe, expect, it } from "vitest";
import { VehicleBehaviorEngine } from "../VehicleBehaviorEngine";
import {
  evaluateVehicleBehavior,
  plannedStartAt,
  startVehicleSession,
} from "../evaluate";
import {
  resolveVehicleBehaviorConfig,
  vehicleBehaviorConfigProblem,
} from "../config";
import type {
  VehicleBehaviorSpec,
  VehicleObservation,
  VehicleProfile,
} from "../contracts";

const HOUR = 3_600_000;
// The issue's example: 60 kWh, 20 -> 80 %, 11 kW AC, arrives 18:00, leaves 07:00.
const ARRIVE = Date.UTC(2026, 0, 1, 18, 0, 0);
const DEPART = Date.UTC(2026, 0, 2, 7, 0, 0);
const profile: VehicleProfile = {
  maxPowerW: 11_000,
  batteryCapacityWh: 60_000,
};
const spec: VehicleBehaviorSpec = {
  policy: { type: "departure-planned" },
  intent: { targetSoc: 80, departureAt: DEPART },
};
const at = (
  s: VehicleBehaviorSpec,
  now: number,
  obs: VehicleObservation = { soc: 20, deliveredWh: 0 },
  p: VehicleProfile = profile,
) => evaluateVehicleBehavior(s, p, startVehicleSession(ARRIVE), obs, now);

// 36 kWh / 11 kW = 3.272727 h = 3 h 16 min 21.818 s before 07:00.
const START = DEPART - (36_000 / 11_000) * HOUR;

describe("departure-planned", () => {
  it("plans the latest start: 03:43:38.182 for the issue's example", () => {
    expect(START).toBeCloseTo(Date.UTC(2026, 0, 2, 3, 43, 38, 182), 0);
    const planned = plannedStartAt(
      {},
      {
        profile,
        intent: spec.intent,
        observation: { soc: 20, deliveredWh: 0 },
      },
    );
    expect(planned).toBeCloseTo(START, 3);
  });

  it("is connected and waiting until then, and asks from then on", () => {
    expect(at(spec, ARRIVE)).toMatchObject({
      phase: "waiting",
      demand: {
        readyToCharge: false,
        requestedPowerW: 0,
        reason: "waiting-for-departure-plan",
      },
      objective: { status: "pending", remainingSoc: 60 },
    });
    expect(at(spec, Date.UTC(2026, 0, 2, 3, 43, 38)).phase).toBe("waiting");
    expect(at(spec, Date.UTC(2026, 0, 2, 3, 43, 39))).toMatchObject({
      phase: "charging",
      demand: {
        readyToCharge: true,
        requestedPowerW: 11_000,
        reason: "departure-start",
      },
    });
  });

  it("starts earlier when it expects less power and keeps a margin", () => {
    const s: VehicleBehaviorSpec = {
      ...spec,
      policy: {
        type: "departure-planned",
        assumedPowerW: 7_400,
        marginMs: 30 * 60_000,
      },
    };
    const planned = DEPART - 30 * 60_000 - (36_000 / 7_400) * HOUR;
    expect(at(s, planned - 1_000).phase).toBe("waiting");
    expect(at(s, planned + 1_000).phase).toBe("charging");
    // It still asks for its ceiling: the assumption only plans the start.
    expect(at(s, planned + 1_000).demand.requestedPowerW).toBe(11_000);
  });

  it("plans along the charging curve (taper above 80 %)", () => {
    const dc: VehicleProfile = {
      maxPowerW: 50_000,
      batteryCapacityWh: 50_000,
      chargingCurve: [
        { socPercent: 0, powerFraction: 1 },
        { socPercent: 80, powerFraction: 1 },
        { socPercent: 100, powerFraction: 0.2 },
      ],
    };
    const s: VehicleBehaviorSpec = {
      policy: { type: "departure-planned" },
      intent: { targetSoc: 90, departureAt: DEPART },
    };
    const hours = 0.6 + (5_000 * Math.log(30 / 50)) / (30_000 - 50_000);
    const planned = DEPART - hours * HOUR;
    expect(at(s, planned - 1_000, undefined, dc).phase).toBe("waiting");
    expect(at(s, planned + 1_000, undefined, dc).phase).toBe("charging");
  });

  it("keeps asking once energy flowed, even if re-planning says later", () => {
    // Before the planned start, but already 1 Wh in: no flip back to waiting.
    expect(at(spec, ARRIVE + HOUR, { soc: 20.01, deliveredWh: 1 }).phase).toBe(
      "charging",
    );
  });

  it("stops at the target before the departure", () => {
    expect(
      at(spec, DEPART - 60_000, { soc: 80, deliveredWh: 36_000 }),
    ).toMatchObject({ phase: "complete", objective: { status: "met" } });
  });

  it("reports an unmet objective at the departure (less than planned arrived)", () => {
    // A CSMS that allocated 5 kW from 03:43:38: 3.27 h x 5 kW = 16.4 kWh.
    expect(at(spec, DEPART, { soc: 47.27, deliveredWh: 16_364 })).toMatchObject(
      {
        phase: "departed",
        objective: { status: "unmet" },
        demand: { readyToCharge: false, stopRequested: false },
      },
    );
  });

  it("plans an energy target without a known SoC as flat at the power", () => {
    const s: VehicleBehaviorSpec = {
      policy: { type: "departure-planned" },
      intent: { requestedEnergyWh: 22_000, departureAt: DEPART },
    };
    // 22 kWh / 11 kW = 2 h before 07:00.
    expect(
      at(s, DEPART - 2 * HOUR - 1, { soc: null, deliveredWh: 0 }).phase,
    ).toBe("waiting");
    expect(at(s, DEPART - 2 * HOUR, { soc: null, deliveredWh: 0 }).phase).toBe(
      "charging",
    );
  });

  it("charges at once when it cannot plan", () => {
    const noDeparture: VehicleBehaviorSpec = {
      policy: { type: "departure-planned" },
      intent: { targetSoc: 80 },
    };
    expect(at(noDeparture, ARRIVE).demand.reason).toBe("departure-unplannable");
    expect(at(spec, ARRIVE, undefined, { maxPowerW: 11_000 }).phase).toBe(
      "charging",
    );
    expect(at(spec, ARRIVE, undefined, {}).phase).toBe("charging");
  });

  it("takes a departure relative to the plug-in", () => {
    const s: VehicleBehaviorSpec = {
      policy: { type: "departure-planned" },
      intent: { targetSoc: 80, departureAfterMs: DEPART - ARRIVE },
    };
    expect(at(s, START - 1_000).phase).toBe("waiting");
    expect(at(s, START + 1_000).phase).toBe("charging");
    expect(
      at(s, DEPART, { soc: 50, deliveredWh: 18_000 }).objective.status,
    ).toBe("unmet");
    // departureAt wins over departureAfterMs.
    const both: VehicleBehaviorSpec = {
      ...s,
      intent: { ...s.intent, departureAt: DEPART + HOUR },
    };
    expect(at(both, START + 1_000).phase).toBe("waiting");
  });

  it("the same profile under other policies behaves as before", () => {
    const immediate = at({ ...spec, policy: { type: "immediate" } }, ARRIVE);
    const delayed = at(
      { ...spec, policy: { type: "delayed", delayMs: 4 * HOUR } },
      ARRIVE,
    );
    expect(immediate.phase).toBe("charging");
    expect(delayed.phase).toBe("waiting");
    expect(at(spec, ARRIVE).phase).toBe("waiting");
  });

  it("replays exactly on an injected clock", () => {
    const run = () => {
      let now = ARRIVE;
      const engine = new VehicleBehaviorEngine(spec, profile, () => now);
      const seen: string[] = [];
      for (let i = 0; i < 14; i++) {
        now = ARRIVE + i * HOUR;
        const s = engine.evaluate({ soc: 20, deliveredWh: 0 });
        seen.push(`${s.phase}:${s.demand.requestedPowerW}`);
      }
      return seen;
    };
    const first = run();
    expect(first).toEqual(run());
    // 18:00 .. 03:00 waiting (10 h), 04:00 .. 07:00 charging or departed.
    expect(first.slice(0, 10).every((x) => x === "waiting:0")).toBe(true);
    expect(first[10]).toBe("charging:11000");
  });
});

describe("departure-planned config", () => {
  it("is a preset", () => {
    expect(
      resolveVehicleBehaviorConfig({ preset: "departure-planned" }),
    ).toEqual({ policy: { type: "departure-planned" } });
  });
  it("validates its fields", () => {
    expect(
      vehicleBehaviorConfigProblem({
        policy: {
          type: "departure-planned",
          assumedPowerW: 7_400,
          marginMs: 0,
        },
        intent: { departureAfterMs: HOUR },
      }),
    ).toBeNull();
    expect(
      vehicleBehaviorConfigProblem({
        policy: { type: "departure-planned", assumedPowerW: -1 },
      }),
    ).toMatch(/assumedPowerW/);
    expect(
      vehicleBehaviorConfigProblem({
        policy: { type: "departure-planned", marginMs: "x" },
      }),
    ).toMatch(/marginMs/);
    expect(
      vehicleBehaviorConfigProblem({
        preset: "departure-planned",
        intent: { departureAfterMs: -5 },
      }),
    ).toMatch(/departureAfterMs/);
  });
});
