import { describe, expect, it } from "vitest";
import { vehicleStatusWireSchema } from "@ocpp-cp-simulator/contracts/events";
import type { VehicleSnapshot } from "@ocpp-cp-simulator/vehicle/contracts";
import { vehicleStatusOf } from "../vehicleStatus";

// #835: the vehicle behavior's snapshot as status surfaces show it.

const waiting: VehicleSnapshot = {
  phase: "waiting",
  demand: {
    requestedPowerW: 0,
    readyToCharge: false,
    stopRequested: false,
    reason: "delayed-start",
  },
  objective: { status: "pending", remainingSoc: 60 },
  elapsedMs: 1_000,
};

describe("vehicleStatusOf (#835)", () => {
  it("is absent without a snapshot", () => {
    expect(vehicleStatusOf(null)).toBeUndefined();
  });

  it("carries the phase, demand and objective, not the elapsed time", () => {
    const status = vehicleStatusOf(waiting);
    expect(status).toEqual({
      phase: "waiting",
      readyToCharge: false,
      requestedPowerW: 0,
      stopRequested: false,
      reason: "delayed-start",
      objective: { status: "pending", remainingSoc: 60 },
    });
    expect(vehicleStatusWireSchema.parse(status)).toEqual(status);
  });

  it("writes a vehicle without a limit of its own as null, which JSON can carry", () => {
    const status = vehicleStatusOf({
      phase: "charging",
      demand: {
        requestedPowerW: Infinity,
        readyToCharge: true,
        stopRequested: false,
      },
      objective: { status: "none" },
      elapsedMs: 0,
    });
    expect(status?.requestedPowerW).toBeNull();
    expect(status).not.toHaveProperty("reason");
    expect(JSON.parse(JSON.stringify(status))).toEqual(status);
    expect(vehicleStatusWireSchema.safeParse(status).success).toBe(true);
  });

  it("the wire schema refuses an unknown phase and extra keys", () => {
    const status = vehicleStatusOf(waiting)!;
    expect(
      vehicleStatusWireSchema.safeParse({ ...status, phase: "flying" }).success,
    ).toBe(false);
    expect(
      vehicleStatusWireSchema.safeParse({ ...status, elapsedMs: 1 }).success,
    ).toBe(false);
  });
});
