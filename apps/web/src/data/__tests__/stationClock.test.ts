import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockInfo } from "@ocpp-cp-simulator/contracts/index";
import { StationClock, stationClockOf } from "../stationClock";

const WALL = Date.parse("2026-12-27T00:00:00.000Z");
const START = Date.parse("2031-02-03T04:00:00.000Z");

function info(kind: ClockInfo["kind"], now: number, scale = 1): ClockInfo {
  return {
    kind,
    scale,
    now: new Date(now).toISOString(),
    wallNow: new Date(WALL).toISOString(),
    origin: new Date(START).toISOString(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(WALL);
});
afterEach(() => vi.useRealTimers());

describe("StationClock: the stations' time as the console knows it", () => {
  it("is the browser's clock on the platform clock, asked once", async () => {
    const getClock = vi.fn(async () => info("real", WALL));
    const clock = new StationClock({ getClock });
    const unwatch = clock.watch(() => {});
    await clock.ready();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clock.now()).toBe(Date.now());
    expect(clock.current()).toBeNull();
    expect(getClock).toHaveBeenCalledTimes(1);
    unwatch();
  });

  it("is the browser's clock without a daemon", async () => {
    const clock = new StationClock({});
    await clock.ready();
    expect(clock.now()).toBe(WALL);
  });

  it("runs a scaled clock on from the last answer", async () => {
    const clock = new StationClock({
      getClock: async () => info("scaled", START, 60),
    });
    await clock.ready();
    vi.setSystemTime(WALL + 1500);
    expect(clock.now()).toBe(START + 90_000);
  });

  it("holds a stepped clock until an event or an answer moves it", async () => {
    let now = START;
    const clock = new StationClock({
      getClock: async () => info("stepped", now),
    });
    const changed = vi.fn();
    const unwatch = clock.watch(changed);
    await clock.ready();
    vi.setSystemTime(WALL + 1500);
    expect(clock.now()).toBe(START);

    clock.reached(START + 10_000);
    expect(clock.now()).toBe(START + 10_000);
    clock.reached(START + 5000);
    expect(clock.now()).toBe(START + 10_000);

    now = START + 60_000;
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(clock.now()).toBe(START + 60_000);
    expect(changed).toHaveBeenCalledTimes(1);
    unwatch();
  });

  it("stops asking when nobody watches", async () => {
    const getClock = vi.fn(async () => info("stepped", START));
    const clock = new StationClock({ getClock });
    const unwatch = clock.watch(() => {});
    await clock.ready();
    unwatch();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getClock).toHaveBeenCalledTimes(1);
  });

  it("is one per service", () => {
    const service = {};
    expect(stationClockOf(service)).toBe(stationClockOf(service));
    expect(stationClockOf(service)).not.toBe(stationClockOf({}));
  });
});
