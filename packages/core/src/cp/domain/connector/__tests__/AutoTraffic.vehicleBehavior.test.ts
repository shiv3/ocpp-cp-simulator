import { describe, expect, it } from "vitest";

import {
  AutoTrafficPlanner,
  autoTrafficSessionBehavior,
  autoTrafficSessionPatch,
  autoTrafficVehiclePatch,
  defaultAutoTrafficConfig,
  validateAutoTrafficConfig,
  type AutoTrafficConfig,
  type AutoTrafficVehicle,
} from "../AutoTraffic";

// #835: background traffic sessions follow a vehicle behavior.

const CONFIG: AutoTrafficConfig = {
  ...defaultAutoTrafficConfig,
  enabled: true,
  seed: 7,
};
const CAR: AutoTrafficVehicle = {
  weight: 1,
  vehicle: { modelName: "Car", batteryCapacityKwh: 60, maxChargingPowerKw: 11 },
};
const DELAYED = { policy: { type: "delayed" as const, delayMs: 60_000 } };

describe("autoTrafficSessionPatch (#835)", () => {
  it("applies nothing without a pool vehicle or a behavior (historical traffic)", () => {
    expect(autoTrafficSessionPatch(CONFIG, undefined)).toBeNull();
  });

  it("is the vehicle patch alone when no behavior is set", () => {
    expect(autoTrafficSessionPatch(CONFIG, CAR)).toEqual(
      autoTrafficVehiclePatch(CAR),
    );
  });

  it("sets the traffic's behavior, with or without a pool vehicle", () => {
    const config = {
      ...CONFIG,
      vehicleBehavior: { preset: "target-soc" as const },
    };
    expect(autoTrafficSessionPatch(config, undefined)).toEqual({
      vehicleBehavior: { preset: "target-soc" },
    });
    expect(autoTrafficSessionPatch(config, CAR)).toEqual({
      ...autoTrafficVehiclePatch(CAR),
      vehicleBehavior: { preset: "target-soc" },
    });
  });

  it("lets the drawn vehicle's own behavior win", () => {
    const config = {
      ...CONFIG,
      vehicleBehavior: { preset: "target-soc" as const },
    };
    const car = { ...CAR, vehicleBehavior: DELAYED };
    expect(autoTrafficSessionBehavior(config, car)).toEqual(DELAYED);
    expect(autoTrafficSessionPatch(config, car)?.vehicleBehavior).toEqual(
      DELAYED,
    );
  });

  it("does not change the seeded draws", () => {
    const draws = (config: AutoTrafficConfig) => {
      const planner = new AutoTrafficPlanner(config, "cp", 1);
      return Array.from({ length: 8 }, () => JSON.stringify(planner.next()));
    };
    const pool = [CAR, { ...CAR, weight: 3 }];
    expect(
      draws({
        ...CONFIG,
        vehiclePool: pool.map((e) => ({ ...e, vehicleBehavior: DELAYED })),
        vehicleBehavior: { preset: "overnight" },
      }),
    ).toEqual(draws({ ...CONFIG, vehiclePool: pool }));
  });
});

describe("validateAutoTrafficConfig vehicleBehavior (#835)", () => {
  it("accepts a preset or a policy", () => {
    expect(
      validateAutoTrafficConfig({
        ...CONFIG,
        vehicleBehavior: { preset: "ev-pause-resume" },
        vehiclePool: [{ ...CAR, vehicleBehavior: DELAYED }],
      }),
    ).toBeNull();
  });

  it("refuses a behavior that cannot run, on the traffic or a pool vehicle", () => {
    expect(
      validateAutoTrafficConfig({
        ...CONFIG,
        vehicleBehavior: { preset: "nope" } as never,
      }),
    ).toMatch(/^vehicleBehavior: unknown vehicleBehavior preset nope/);
    expect(
      validateAutoTrafficConfig({
        ...CONFIG,
        vehiclePool: [
          CAR,
          {
            ...CAR,
            vehicleBehavior: { policy: { type: "delayed", delayMs: -1 } },
          },
        ],
      }),
    ).toMatch(/^vehiclePool\[1\]\.vehicleBehavior: delayed\.delayMs/);
  });
});
