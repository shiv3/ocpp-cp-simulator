import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../../shared/clock";
import { StationTimers } from "../StationTimers";

describe("StationTimers", () => {
  it("runs the handler of the kind with the key when a deadline falls due", async () => {
    const clock = new VirtualClock({ start: 0 });
    const timers = new StationTimers(clock);
    const seen: string[] = [];
    timers.register("conn", (key) => seen.push(`conn:${key}@${clock.now()}`));
    timers.register("hb", (key) => seen.push(`hb:${JSON.stringify(key)}`));
    timers.arm("conn:2", 500);
    timers.arm("hb", 100);
    expect(timers.armed()).toEqual(["hb", "conn:2"]);
    expect(timers.snapshot().deadlines["conn:2"]?.dueAt).toBe(500);
    await clock.advanceBy(1000);
    expect(seen).toEqual(['hb:""', "conn:2@500"]);
    expect(timers.armed()).toEqual([]);
  });

  it("fires deadlines on one instant, and a station timer set by other code, in the order they were armed", async () => {
    const clock = new VirtualClock({ start: 0 });
    const timers = new StationTimers(clock);
    const seen: string[] = [];
    timers.register("k", (key) => seen.push(key));
    timers.arm("k:a", 100);
    clock.setTimeout(() => seen.push("raw"), 100);
    timers.arm("k:b", 100);
    timers.arm("k:a", 100); // moved: behind b now
    await clock.advanceBy(100);
    expect(seen).toEqual(["raw", "b", "a"]);
  });

  it("cancel and cancelKind disarm; dispose drops everything for good", async () => {
    const clock = new VirtualClock({ start: 0 });
    const timers = new StationTimers(clock);
    let n = 0;
    timers.register("k", () => n++);
    timers.arm("k:1", 10);
    timers.arm("k:2", 10);
    timers.arm("other", 10);
    expect(timers.cancel("k:1")).toBe(true);
    expect(timers.cancel("k:1")).toBe(false);
    timers.cancelKind("k");
    expect(timers.armed()).toEqual(["other"]);
    timers.dispose();
    timers.arm("k:3", 10);
    expect(clock.pending).toBe(0);
    await clock.advanceBy(100);
    expect(n).toBe(0);
  });
});
