import { describe, expect, it } from "vitest";
import { Logger, LogLevel } from "../../../shared/Logger";
import { ScaledClock, VirtualClock } from "../../../shared/clock";
import { StationTimers } from "../../services/StationTimers";
import { OCPPStatus } from "../../types/OcppTypes";
import { Connector } from "../Connector";
import type { EVSettings } from "../EVSettings";
import type { Transaction } from "../Transaction";
import { LateClock } from "../../../../test/LateClock";

// `meter.energyFromPower`: when the seconds of the register are computed must
// not show. Two connectors live through the same session, one of them heard at
// every second, and read the same whenever either is looked at.

const T0 = Date.UTC(2030, 0, 1);
const VEHICLE: Partial<EVSettings> = {
  maxChargingPowerKw: 50,
  currentType: "DC",
  batteryCapacityKwh: 30,
  initialSoc: 20,
  targetSoc: 90,
  chargingCurve: [
    { socPercent: 0, powerFraction: 1 },
    { socPercent: 50, powerFraction: 1 },
    { socPercent: 100, powerFraction: 0.1 },
  ],
};

function rig(options: { followed?: boolean; maxLateMs?: number } = {}) {
  const base = new VirtualClock({ start: T0 });
  const clock = options.maxLateMs
    ? new LateClock(base, options.maxLateMs)
    : base;
  const connector = new Connector(
    1,
    new Logger(LogLevel.ERROR),
    undefined,
    clock,
    new StationTimers(clock),
  );
  const heard: number[] = [];
  if (options.followed) {
    connector.events.on("meterValueChange", ({ meterValue }) =>
      heard.push(meterValue),
    );
  }
  connector.setMeterRealism({ energyFromPower: true });
  connector.evSettings = { ...connector.evSettings, ...VEHICLE };
  connector.status = OCPPStatus.Charging;
  connector.beginTransaction({
    id: 1,
    connectorId: 1,
    tagId: "TAG",
    meterStart: 0,
    meterStop: null,
    startTime: new Date(T0),
    stopTime: null,
    meterSent: false,
  } as Transaction);
  const read = () => ({
    wh: connector.meterValue,
    soc: connector.soc,
    w: connector.operatingPoint().acceptedW,
  });
  return { clock: base, connector, heard, read };
}

describe("ImportIntegral", () => {
  it("gives the same register whether each second is heard or not", async () => {
    const eager = rig({ followed: true });
    const lazy = rig();
    const both = async (
      ms: number,
      change: (c: Connector) => void = () => undefined,
    ) => {
      for (const { clock, connector } of [eager, lazy]) {
        await clock.advanceBy(ms);
        change(connector);
      }
      expect(lazy.read()).toEqual(eager.read());
    };
    await both(61_000);
    await both(250);
    await both(7_300, (c) =>
      c.applyEvSettingsOverride({ maxChargingPowerKw: 7 }),
    );
    await both(600_000, (c) =>
      c.applyEvSettingsOverride({ maxChargingPowerKw: 50 }),
    );
    await both(1_000_123, (c) => c.markEvReady(false));
    await both(1_700, (c) => (c.soc = 41.5));
    await both(900_000, (c) => (c.status = OCPPStatus.SuspendedEV));
    await both(100_000, (c) => (c.status = OCPPStatus.Charging));
    await both(3_600_000);
    expect(eager.heard.length).toBeGreaterThan(1_000);
  });

  it("keeps its seconds when the timers fire late, as on a real clock", async () => {
    const punctual = rig({ followed: true });
    const late = rig({ followed: true, maxLateMs: 12 });
    for (const { clock } of [punctual, late]) await clock.advanceBy(600_500);
    expect(late.heard).toHaveLength(600);
    expect(late.heard).toEqual(punctual.heard);
  });

  it("after a restore takes its first second behind the timers armed until then", async () => {
    const limited = (c: Connector) => () =>
      c.applyEvSettingsOverride({ maxChargingPowerKw: 7 });
    const src = rig();
    src.clock.setTimeout(limited(src.connector), 41_000);
    await src.clock.advanceBy(40_999);

    const dst = rig();
    await dst.clock.advanceBy(40_999);
    // The timer of the limit is armed again as the station is put together.
    dst.clock.setTimeout(limited(dst.connector), 1);
    dst.connector.liveState.resume(src.connector.liveState.read());

    for (const { clock } of [src, dst]) await clock.advanceBy(60_000);
    expect(dst.read()).toEqual(src.read());
  });

  it("arms no timer while nothing can happen that nobody asks for", async () => {
    const { clock, read } = rig();
    expect(clock.pending).toBe(0);
    await clock.advanceBy(600_000);
    expect(clock.fired).toBe(0);
    expect(read().wh).toBe(8_333);
  });

  it("computes each second as it passes only while somebody listens", async () => {
    const { clock, connector, heard } = rig();
    await clock.advanceBy(60_000);
    const off = connector.events.on("meterValueChange", ({ meterValue }) =>
      heard.push(meterValue),
    );
    // The minute before is over: it is not told again.
    expect(heard).toEqual([]);
    await clock.advanceBy(3_000);
    expect(heard).toEqual([847, 861, 875]);
    off();
    expect(clock.pending).toBe(0);
  });

  it("tells once that the register moved, however many seconds it computed", async () => {
    const { clock, connector } = rig();
    let moved = 0;
    connector.events.on("energyMoved", () => moved++);
    await clock.advanceBy(300_000);
    expect(moved).toBe(0);
    connector.catchUpRegister();
    expect(moved).toBe(1);
    connector.catchUpRegister();
    expect(moved).toBe(1);
  });

  it("wakes by itself for an allowance that runs out", async () => {
    const { clock, connector } = rig();
    let exhaustedAt = 0;
    connector.events.on("invalidIdEnergyExhausted", () => {
      exhaustedAt = clock.now() - T0;
      connector.status = OCPPStatus.SuspendedEVSE; // as the station does
    });
    connector.holdEnergyForInvalidId(2_000);
    await clock.advanceBy(3_600_000);
    // 2,000 Wh at 50 kW are 144 s.
    expect(exhaustedAt).toBe(144_000);
    expect(connector.meterValue).toBe(2_000);
    expect(clock.fired).toBeLessThan(5);
  });

  it("passes a long span without power in one go", async () => {
    const { clock, connector } = rig();
    await clock.advanceBy(10_000);
    connector.status = OCPPStatus.SuspendedEV;
    const before = connector.meterValue;
    await clock.advanceBy(50 * 365 * 86_400_000);
    expect(connector.meterValue).toBe(before);
    connector.status = OCPPStatus.Charging;
    await clock.advanceBy(72_000);
    expect(connector.meterValue).toBe(before + 1_000);
  });

  it("stands still when the clock is set back, and goes on after", async () => {
    const base = new VirtualClock({ start: T0 });
    const clock = new ScaledClock(1, base);
    const connector = new Connector(
      1,
      new Logger(LogLevel.ERROR),
      undefined,
      clock,
      new StationTimers(clock),
    );
    connector.setMeterRealism({ energyFromPower: true });
    connector.evSettings = { ...connector.evSettings, ...VEHICLE };
    connector.status = OCPPStatus.Charging;
    connector.beginTransaction({
      id: 1,
      connectorId: 1,
      tagId: "TAG",
      meterStart: 0,
      meterStop: null,
      startTime: new Date(T0),
      stopTime: null,
      meterSent: false,
    } as Transaction);
    await base.advanceBy(72_000);
    expect(connector.meterValue).toBe(1_000);
    clock.retarget({ now: T0 });
    expect(connector.meterValue).toBe(1_000);
    await base.advanceBy(144_000);
    expect(connector.meterValue).toBe(2_000);
  });
});
