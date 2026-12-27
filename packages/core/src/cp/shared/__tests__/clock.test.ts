import { describe, expect, it, vi } from "vitest";
import {
  RealClock,
  ScaledClock,
  VirtualClock,
  drainMicrotasks,
  realClock,
  type SimClock,
} from "../clock";
import { RngStreams, systemRngStreams } from "../rng";

describe("ScaledClock", () => {
  it("refuses a scale that is not a number above 0", () => {
    for (const scale of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new ScaledClock(scale)).toThrow(RangeError);
    }
  });

  it("runs timers and now() at the scale of the base clock", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2031-02-03T04:05:06.000Z"));
      const clock = new ScaledClock(10);
      const start = clock.now();
      expect(start).toBe(Date.parse("2031-02-03T04:05:06.000Z"));
      const fn = vi.fn();
      clock.setTimeout(fn, 1000); // 100 real ms
      vi.advanceTimersByTime(99);
      expect(fn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(clock.now() - start).toBe(1000);
      const tick = vi.fn();
      const handle = clock.setInterval(tick, 500); // every 50 real ms
      vi.advanceTimersByTime(160);
      clock.clearInterval(handle);
      vi.advanceTimersByTime(500);
      expect(tick).toHaveBeenCalledTimes(3);
      const cancelled = vi.fn();
      clock.clearTimeout(clock.setTimeout(cancelled, 100));
      vi.advanceTimersByTime(100);
      expect(cancelled).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is the wall clock at scale 1", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2031-02-03T04:05:06.000Z"));
      const clock = new ScaledClock(1);
      vi.advanceTimersByTime(2500);
      expect(clock.now()).toBe(realClock.now());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ScaledClock origin and retarget", () => {
  const T0 = Date.parse("2031-02-03T04:05:06.000Z");

  it("starts at the instant it is given, and advances from there at the scale", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2040-01-01T00:00:00.000Z"));
      const clock = new ScaledClock(60, realClock, T0);
      expect(clock.now()).toBe(T0);
      vi.advanceTimersByTime(1000);
      expect(clock.now()).toBe(T0 + 60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("two clocks of one origin and scale read the same instant", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2040-01-01T00:00:00.000Z"));
      const a = new ScaledClock(240, realClock, T0);
      vi.advanceTimersByTime(680);
      const b = new ScaledClock(240, realClock, T0);
      // Made 680 ms apart, they started from the same instant but a read now
      // differs by the creation gap: the point of sharing ONE clock.
      expect(a.now() - b.now()).toBe(680 * 240);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps time continuous when only the scale changes, and re-paces pending timers", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2040-01-01T00:00:00.000Z"));
      const clock = new ScaledClock(10, realClock, T0);
      const fn = vi.fn();
      clock.setTimeout(fn, 10_000); // 1000 real ms at x10
      vi.advanceTimersByTime(500); // 5000 simulated ms gone
      expect(clock.now()).toBe(T0 + 5000);
      clock.retarget({ scale: 100 });
      expect(clock.scale).toBe(100);
      expect(clock.now()).toBe(T0 + 5000);
      // 5000 simulated ms are left: 50 real ms at x100.
      vi.advanceTimersByTime(49);
      expect(fn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a jump forward fires the timers it passes, in due order, and a jump back delays them", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2040-01-01T00:00:00.000Z"));
      const clock = new ScaledClock(1, realClock, T0);
      const order: string[] = [];
      clock.setTimeout(() => order.push("late"), 60_000);
      clock.setTimeout(() => order.push("early"), 10_000);
      const tick = vi.fn();
      clock.setInterval(tick, 20_000);
      clock.retarget({ now: T0 + 65_000 });
      expect(clock.now()).toBe(T0 + 65_000);
      vi.advanceTimersByTime(10);
      expect(order).toEqual(["early", "late"]);
      // Ticks at 20 s, 40 s and 60 s were passed.
      expect(tick).toHaveBeenCalledTimes(3);

      const later = vi.fn();
      clock.setTimeout(later, 1000);
      clock.retarget({ now: clock.now() - 10_000 });
      vi.advanceTimersByTime(1000);
      expect(later).not.toHaveBeenCalled();
      vi.advanceTimersByTime(10_000);
      expect(later).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a bad scale or instant", () => {
    const clock = new ScaledClock(2);
    expect(() => clock.retarget({ scale: 0 })).toThrow(RangeError);
    expect(() => clock.retarget({ now: Number.NaN })).toThrow(RangeError);
    expect(() => new ScaledClock(2, realClock, Number.NaN)).toThrow(RangeError);
  });
});

describe("RealClock", () => {
  it("reads the globals at call time, so fake timers steer it", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2031-02-03T04:05:06.000Z"));
      const fn = vi.fn();
      const handle = realClock.setTimeout(fn, 1000);
      expect(realClock.now()).toBe(Date.parse("2031-02-03T04:05:06.000Z"));
      vi.advanceTimersByTime(999);
      expect(fn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(fn).toHaveBeenCalledTimes(1);
      realClock.clearTimeout(handle);
      const tick = vi.fn();
      const interval = realClock.setInterval(tick, 10);
      vi.advanceTimersByTime(35);
      realClock.clearInterval(interval);
      vi.advanceTimersByTime(100);
      expect(tick).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a SimClock", () => {
    const clock: SimClock = new RealClock();
    expect(typeof clock.now()).toBe("number");
  });
});

describe("VirtualClock", () => {
  it("fires timers in (time, owner, sequence) order", async () => {
    const clock = new VirtualClock({ start: 0 });
    const a = clock.scoped("cp-a");
    const b = clock.scoped("cp-b");
    const order: string[] = [];
    b.setTimeout(() => order.push("b1"), 10);
    a.setTimeout(() => order.push("a1"), 10);
    a.setTimeout(() => order.push("a2"), 10);
    b.setTimeout(() => order.push("b0"), 5);
    await clock.advanceBy(10);
    expect(order).toEqual(["b0", "a1", "a2", "b1"]);
    expect(clock.now()).toBe(10);
  });

  it("does not run a timer that is not yet due, and never goes backwards", async () => {
    const clock = new VirtualClock({ start: 100 });
    const fn = vi.fn();
    clock.setTimeout(fn, 50);
    await clock.advanceTo(149);
    expect(fn).not.toHaveBeenCalled();
    await clock.advanceTo(50);
    expect(clock.now()).toBe(149);
    await clock.advanceTo(150);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("settles an async continuation before the next timer fires", async () => {
    const clock = new VirtualClock({ start: 0 });
    const log: string[] = [];
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => clock.setTimeout(resolve, ms));
    void (async () => {
      await sleep(10);
      log.push("first");
      await Promise.resolve();
      await Promise.resolve();
      await sleep(0);
      log.push("second");
    })();
    clock.setTimeout(() => log.push("plain"), 10);
    await clock.advanceBy(10);
    // "first" resumed and re-armed its sleep(0) before "plain" ran; the new
    // timer is due at 10 too and sorts after the one armed earlier.
    expect(log).toEqual(["first", "plain", "second"]);
  });

  it("tells whether a timer due now has had its turn", async () => {
    const clock = new VirtualClock({ start: 0 });
    const scaled = new ScaledClock(10, clock);
    const seen: Record<string, boolean[]> = {};
    const ask = (name: string) => {
      // Of a timer due now that was armed at 2, at 5 and at 7.
      seen[name] = [2, 5, 7].map((at) => clock.hasPassed(at));
      seen[`${name}, scaled`] = [20, 50, 70].map((at) => scaled.hasPassed(at));
    };
    ask("outside a timer");
    await clock.advanceTo(5);
    clock.setTimeout(() => {
      ask("armed at 5");
      void Promise.resolve().then(() => ask("what it left to a promise"));
    }, 5);
    await clock.advanceTo(10);
    const interval = clock.setInterval(() => ask("an interval"), 3);
    await clock.advanceTo(16);
    clock.clearInterval(interval);
    expect(seen).toEqual({
      "outside a timer": [true, true, true],
      "outside a timer, scaled": [true, true, true],
      "armed at 5": [true, true, false],
      "armed at 5, scaled": [true, true, false],
      "what it left to a promise": [true, true, false],
      "what it left to a promise, scaled": [true, true, false],
      "an interval": [true, true, true],
      "an interval, scaled": [true, true, true],
    });
  });

  it("cancels timers and intervals", async () => {
    const clock = new VirtualClock({ start: 0 });
    const fn = vi.fn();
    const timer = clock.setTimeout(fn, 5);
    clock.clearTimeout(timer);
    const tick = vi.fn();
    const interval = clock.setInterval(() => {
      tick();
      if (tick.mock.calls.length === 3) clock.clearInterval(interval);
    }, 10);
    await clock.advanceBy(1000);
    expect(fn).not.toHaveBeenCalled();
    expect(tick).toHaveBeenCalledTimes(3);
    expect(clock.pending).toBe(0);
  });

  it("runUntilIdle drains the queue and refuses to spin on an interval", async () => {
    const clock = new VirtualClock({ start: 0 });
    const hits: number[] = [];
    clock.setTimeout(() => {
      hits.push(clock.now());
      clock.setTimeout(() => hits.push(clock.now()), 7);
    }, 3);
    await clock.runUntilIdle();
    expect(hits).toEqual([3, 10]);

    clock.setInterval(() => undefined, 5);
    await expect(clock.runUntilIdle({ maxTimers: 50 })).rejects.toThrow(
      /still busy/,
    );
  });

  it("a timer callback that throws surfaces from the advance", async () => {
    const clock = new VirtualClock({ start: 0 });
    clock.setTimeout(() => {
      throw new Error("boom");
    }, 1);
    await expect(clock.advanceBy(5)).rejects.toThrow("boom");
  });

  it("drainMicrotasks lets queued promise chains finish", async () => {
    let done = false;
    void Promise.resolve()
      .then(() => Promise.resolve())
      .then(() => Promise.resolve())
      .then(() => {
        done = true;
      });
    await drainMicrotasks();
    expect(done).toBe(true);
  });
});

describe("RngStreams", () => {
  it("replays: the same seed, charger and stream give the same numbers", () => {
    const a = new RngStreams("seed-1").stream("cp-1", "wait");
    const b = new RngStreams("seed-1").stream("cp-1", "wait");
    expect(Array.from({ length: 8 }, () => a.next())).toEqual(
      Array.from({ length: 8 }, () => b.next()),
    );
  });

  it("differs by seed, charger and stream", () => {
    const draw = (seed: string, cp: string, name: string) =>
      new RngStreams(seed).stream(cp, name).next();
    const base = draw("s", "cp-1", "wait");
    expect(draw("t", "cp-1", "wait")).not.toBe(base);
    expect(draw("s", "cp-2", "wait")).not.toBe(base);
    expect(draw("s", "cp-1", "other")).not.toBe(base);
  });

  it("adding a charger or a stream does not move another stream", () => {
    const alone = new RngStreams("s");
    const crowded = new RngStreams("s");
    crowded.stream("cp-0", "x").next();
    crowded.stream("cp-2", "wait").next();
    const expected = Array.from({ length: 5 }, () =>
      alone.stream("cp-1", "wait").next(),
    );
    const actual = Array.from({ length: 5 }, () =>
      crowded.stream("cp-1", "wait").next(),
    );
    expect(actual).toEqual(expected);
  });

  it("returns one stream per key, so draws continue", () => {
    const streams = new RngStreams(7);
    const first = streams.stream("cp", "s").next();
    expect(streams.stream("cp", "s").next()).not.toBe(first);
  });

  it("stays in range and mints v4-shaped uuids", () => {
    const rng = new RngStreams("range").stream("cp", "r");
    for (let i = 0; i < 1000; i++) {
      const n = rng.next();
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
      const k = rng.int(5, 9);
      expect(k).toBeGreaterThanOrEqual(5);
      expect(k).toBeLessThan(9);
    }
    expect(rng.uuid()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(() => rng.pick([])).toThrow();
  });

  it("system streams are the platform's", () => {
    const rng = systemRngStreams.stream("cp", "x");
    expect(rng.uuid()).toMatch(/^[0-9a-f-]{36}$/);
    expect(rng.int(0, 1)).toBe(0);
  });
});
