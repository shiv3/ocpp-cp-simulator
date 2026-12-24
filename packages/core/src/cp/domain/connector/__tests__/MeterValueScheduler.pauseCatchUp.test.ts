import { describe, expect, it } from "vitest";
import { MeterValueScheduler } from "../MeterValueScheduler";
import {
  type AutoMeterValueConfig,
  getMeterValueAtTime,
} from "../MeterValueCurve";
import { VirtualClock } from "../../../shared/clock";

// 0 -> 50 kWh over 1800 s, a 10 s tick: about 278 Wh per tick on the curve.
const config: AutoMeterValueConfig = {
  enabled: true,
  curvePoints: [
    { time: 0, value: 0 },
    { time: 1800, value: 50 },
  ],
  intervalSeconds: 10,
  autoCalculateInterval: false,
};

function idealWh(seconds: number): number {
  return getMeterValueAtTime(seconds, config) * 1000;
}

function rig(startRegister = 0) {
  const clock = new VirtualClock();
  const state = { register: startRegister, cap: Infinity };
  const sent: number[] = [];
  const scheduler = new MeterValueScheduler(
    1,
    {
      getCurrentValue: () => state.register,
      updateValue: (v) => {
        state.register = v;
      },
      onSend: () => sent.push(state.register),
      getScheduleLimitWatts: () => state.cap,
    },
    undefined,
    clock,
  );
  return { clock, state, sent, scheduler };
}

describe("MeterValueScheduler: no catch-up after a paused curve phase", () => {
  it("does not deliver the energy a 0 W pause withheld in one tick", async () => {
    const { clock, state, sent, scheduler } = rig();
    state.cap = 0;
    scheduler.start({ kind: "curve", config });
    await clock.advanceBy(900_000);
    expect(state.register).toBe(0);

    state.cap = Infinity;
    for (let i = 0; i < 30; i++) await clock.advanceBy(10_000);
    scheduler.stop();

    const resumed = sent.slice(-31);
    for (let i = 1; i < resumed.length; i++) {
      const t = 900 + i * 10;
      const slopeWh = idealWh(t) - idealWh(t - 10);
      expect(resumed[i] - resumed[i - 1]).toBeLessThanOrEqual(
        Math.ceil(slopeWh) + 1,
      );
    }
    // 300 s of curve after the pause, not 1200 s.
    expect(state.register).toBeLessThanOrEqual(
      Math.ceil(idealWh(1200) - idealWh(900)) + 1,
    );
    expect(state.register).toBeGreaterThan(0);
  });

  it("follows the curve's rate, not a finite charger cap, after the pause", async () => {
    const { clock, state, scheduler } = rig();
    state.cap = 0;
    scheduler.start({ kind: "curve", config });
    await clock.advanceBy(900_000);
    // 200 kW, twice the curve's 100 kW slope.
    state.cap = 200_000;
    const before = state.register;
    await clock.advanceBy(10_000);
    scheduler.stop();
    expect(state.register - before).toBeLessThanOrEqual(
      Math.ceil(idealWh(910) - idealWh(900)) + 1,
    );
  });

  it("leaves a session that was never held byte-identical to the curve", async () => {
    for (const start of [0, 12_345]) {
      const { clock, sent, scheduler } = rig(start);
      scheduler.start({ kind: "curve", config });
      for (let i = 0; i < 200; i++) await clock.advanceBy(10_000);
      scheduler.stop();
      const expected = Array.from({ length: 200 }, (_, i) =>
        Math.round(start + idealWh((i + 1) * 10)),
      );
      expect(sent).toEqual(expected);
    }
  });

  it("leaves a session under a cap that never binds unchanged", async () => {
    const free = rig();
    const capped = rig();
    capped.state.cap = 1_000_000; // 1 MW, far above the 100 kW slope
    free.scheduler.start({ kind: "curve", config });
    capped.scheduler.start({ kind: "curve", config });
    for (let i = 0; i < 200; i++) {
      await free.clock.advanceBy(10_000);
      await capped.clock.advanceBy(10_000);
    }
    free.scheduler.stop();
    capped.scheduler.stop();
    expect(capped.sent).toEqual(free.sent);
  });
});

describe("MeterValueScheduler: auto interval in seconds", () => {
  it("ticks about 100 times over an 1800 s curve (every 18 s)", async () => {
    const { clock, sent, scheduler } = rig();
    scheduler.start({
      kind: "curve",
      config: { ...config, autoCalculateInterval: true },
    });
    await clock.advanceBy(180_000);
    scheduler.stop();
    expect(sent).toHaveLength(10);
  });

  it("clamps to 5 s and 60 s", async () => {
    const short = rig();
    short.scheduler.start({
      kind: "curve",
      config: {
        ...config,
        autoCalculateInterval: true,
        curvePoints: [
          { time: 0, value: 0 },
          { time: 100, value: 1 },
        ],
      },
    });
    await short.clock.advanceBy(60_000);
    short.scheduler.stop();
    expect(short.sent).toHaveLength(12);

    const long = rig();
    long.scheduler.start({
      kind: "curve",
      config: {
        ...config,
        autoCalculateInterval: true,
        curvePoints: [
          { time: 0, value: 0 },
          { time: 36_000, value: 100 },
        ],
      },
    });
    await long.clock.advanceBy(600_000);
    long.scheduler.stop();
    expect(long.sent).toHaveLength(10);
  });
});
