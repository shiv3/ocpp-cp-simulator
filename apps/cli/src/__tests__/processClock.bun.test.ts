import { afterEach, describe, expect, test } from "bun:test";
import { realClock } from "@ocpp-cp-simulator/core/cp/shared/clock";
import {
  processClock,
  processSimulationOptions,
  setProcessTimeScale,
} from "../timeScale";

describe("process clock", () => {
  afterEach(() => setProcessTimeScale(1));

  test("scale 1 is the platform clock and adds no simulation options", () => {
    setProcessTimeScale(1);
    expect(processClock()).toBe(realClock);
    expect(processSimulationOptions()).toEqual({});
  });

  test("charge points created at different moments share one clock", async () => {
    setProcessTimeScale(20);
    const first = processSimulationOptions().clock!;
    await new Promise((r) => setTimeout(r, 60));
    const second = processSimulationOptions().clock!;
    expect(second).toBe(first);
    // One time line: a reading of one lies between two readings of the other.
    // (A fixed distance fails when 1 ms, 20 ms of this clock, passes between.)
    const before = first.now();
    const between = second.now();
    expect(between).toBeGreaterThanOrEqual(before);
    expect(between).toBeLessThanOrEqual(first.now());
  });

  test("setting the scale again starts a fresh clock at the new pace", () => {
    setProcessTimeScale(20);
    const first = processClock();
    setProcessTimeScale(50);
    expect(processClock()).not.toBe(first);
  });
});
