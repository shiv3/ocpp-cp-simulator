import { afterEach, describe, expect, it } from "bun:test";
import { realClock } from "@ocpp-cp-simulator/core/cp/shared/clock";
import {
  getProcessTimeScale,
  MAX_TIME_SCALE,
  processClock,
  processSimulationOptions,
  setProcessTimeScale,
} from "../timeScale";

afterEach(() => setProcessTimeScale(1));

describe("process time scale (--time-scale)", () => {
  it("is 1 by default, with the platform clock and no simulation options", () => {
    expect(getProcessTimeScale()).toBe(1);
    expect(processClock()).toBe(realClock);
    expect(processSimulationOptions()).toEqual({});
  });
  it("a scale above 1 gives a faster clock and passes it as simulation options", () => {
    setProcessTimeScale(60);
    expect(getProcessTimeScale()).toBe(60);
    const clock = processClock();
    expect(clock).not.toBe(realClock);
    expect(processSimulationOptions().clock).toBeDefined();
  });
  it("a scale below 1 slows the clock down and is accepted", () => {
    setProcessTimeScale(0.5);
    expect(getProcessTimeScale()).toBe(0.5);
    expect(processClock()).not.toBe(realClock);
  });
  it("accepts the upper bound", () => {
    setProcessTimeScale(MAX_TIME_SCALE);
    expect(getProcessTimeScale()).toBe(MAX_TIME_SCALE);
  });
  it.each([0, -1, NaN, Infinity, MAX_TIME_SCALE + 1])(
    "refuses %p and keeps the previous scale",
    (bad) => {
      setProcessTimeScale(5);
      expect(() => setProcessTimeScale(bad)).toThrow(RangeError);
      expect(getProcessTimeScale()).toBe(5);
    },
  );
  it("the error names the limit", () => {
    expect(() => setProcessTimeScale(0)).toThrow(`at most ${MAX_TIME_SCALE}`);
  });
});
