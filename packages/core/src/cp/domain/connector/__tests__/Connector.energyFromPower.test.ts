import { afterEach, describe, expect, it, vi } from "vitest";
import { chargerCapabilitiesSchema } from "@ocpp-cp-simulator/contracts/chargerCapabilities";
import { Connector } from "../Connector";
import { Logger, LogLevel } from "../../../shared/Logger";
import { OCPPStatus } from "../../types/OcppTypes";
import { buildSampledValues } from "../MeterValueBuilder";
import { meterRealismProblem, type MeterRealism } from "../MeterRealism";
import type { EVSettings } from "../EVSettings";
import type { Transaction } from "../Transaction";

/**
 * `meter.energyFromPower`: the import register integrates the
 * `Power.Active.Import` the samples report (E = ∫P dt; 1.6 §7.31 and 2.0.1
 * MeasurandEnumType read both from one meter). Off, the register follows
 * the configured increment as before, which the first case of each pair
 * pins. Every expected value below is P × t / 3600 s/h, rounded to a whole
 * watt-hour as the register is.
 */

const T0 = Date.UTC(2030, 0, 1, 0, 0, 0);

afterEach(() => vi.useRealTimers());

function charging(
  meter: MeterRealism | undefined,
  ev: Partial<EVSettings>,
  setup: (c: Connector) => void = () => undefined,
): Connector {
  vi.useFakeTimers({ now: T0 });
  const connector = new Connector(1, new Logger(LogLevel.ERROR));
  connector.evSettings = { ...connector.evSettings, ...ev };
  connector.setMeterRealism(meter);
  connector.socMeterSyncEnabled = false;
  setup(connector);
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
  return connector;
}

const ON: MeterRealism = { energyFromPower: true };
const DC_150 = { maxChargingPowerKw: 150, currentType: "DC" } as const;
const AC_11 = { maxChargingPowerKw: 11, currentType: "AC", phases: 3 } as const;
const increment = (c: Connector) =>
  c.setIncrementFallback({ intervalSeconds: 10, incrementValue: 1000 });
const power = (c: Connector) =>
  Number(
    buildSampledValues(c, ["Power.Active.Import"], "Sample.Periodic")[0].value,
  );

describe("meter.energyFromPower: the register integrates the reported power", () => {
  it("V1 off: a 1000 Wh / 10 s increment moves the register while 150 kW is reported", () => {
    const c = charging(undefined, DC_150, increment);
    vi.advanceTimersByTime(30_000);
    expect(power(c)).toBe(150_000);
    expect(c.meterValue).toBe(3000);
    c.dispose();
  });

  it("V1 on: 150 kW for 10 s is 416.7 Wh, for 30 s 1250 Wh, whatever the increment", () => {
    const c = charging(ON, DC_150, increment);
    vi.advanceTimersByTime(10_000);
    expect(power(c)).toBe(150_000);
    expect(c.meterValue).toBe(417); // 150000 × 10 / 3600 = 416.67
    vi.advanceTimersByTime(20_000);
    expect(c.meterValue).toBe(1250); // 150000 × 30 / 3600
    c.dispose();
  });

  it("V1b off: no meter strategy, the register stands still at 150 kW", () => {
    const c = charging(undefined, DC_150);
    vi.advanceTimersByTime(60_000);
    expect(power(c)).toBe(150_000);
    expect(c.meterValue).toBe(0);
    c.dispose();
  });

  it("V1b on: no meter strategy, 150 kW for 60 s is 2500 Wh", () => {
    const c = charging(ON, DC_150);
    vi.advanceTimersByTime(60_000);
    expect(c.meterValue).toBe(2500); // 150000 × 60 / 3600
    c.dispose();
  });

  it("V2 off: charger cap 22 kW, EV 11 kW, no curve: the register rises at 22 kW", () => {
    const c = charging(undefined, AC_11, (x) => {
      x.setMaxDeliveryPowerW(22_000);
      increment(x);
    });
    vi.advanceTimersByTime(10_000);
    expect(power(c)).toBe(11_000);
    expect(c.meterValue).toBe(61); // 22000 × 10 / 3600 = 61.1
    c.dispose();
  });

  it("V2 on: charger cap 22 kW, EV 11 kW, no curve: 11 kW for 36 s is 110 Wh", () => {
    const c = charging(ON, AC_11, (x) => {
      x.setMaxDeliveryPowerW(22_000);
      increment(x);
    });
    vi.advanceTimersByTime(10_000);
    expect(c.meterValue).toBe(31); // 11000 × 10 / 3600 = 30.56
    vi.advanceTimersByTime(26_000);
    expect(c.meterValue).toBe(110); // 11000 × 36 / 3600
    c.dispose();
  });

  it("on: nothing accumulates while the connector is not Charging", () => {
    const c = charging(ON, AC_11);
    vi.advanceTimersByTime(36_000);
    expect(c.meterValue).toBe(110);
    c.status = OCPPStatus.SuspendedEV;
    vi.advanceTimersByTime(60_000);
    expect(power(c)).toBe(0);
    expect(c.meterValue).toBe(110);
    c.status = OCPPStatus.Charging;
    vi.advanceTimersByTime(36_000);
    expect(c.meterValue).toBe(220);
    c.dispose();
  });

  it("on: a read between timer ticks reads the energy up to that instant", () => {
    const c = charging(ON, DC_150);
    vi.advanceTimersByTime(1_000);
    vi.setSystemTime(T0 + 1_480); // no timer fires: the read integrates
    expect(c.meterValue).toBe(62); // 150000 × 1.48 / 3600 = 61.67
    c.dispose();
  });

  it("on: stopping the transaction stops the integral", () => {
    const c = charging(ON, DC_150);
    vi.advanceTimersByTime(24_000);
    expect(c.meterValue).toBe(1000);
    c.stopTransaction();
    vi.advanceTimersByTime(60_000);
    expect(c.meterValue).toBe(1000);
    c.dispose();
  });

  it("validates the field in the core check and the contract schema", () => {
    expect(meterRealismProblem({ energyFromPower: true })).toBeNull();
    expect(meterRealismProblem({ energyFromPower: "yes" })).toBe(
      "meter.energyFromPower must be a boolean",
    );
    const caps = (meter: unknown) =>
      chargerCapabilitiesSchema.safeParse({
        connectors: [{ connectorId: 1, maxDeliveryPowerW: 22_000, meter }],
      })
        .success;
    expect(caps({ energyFromPower: true })).toBe(true);
    expect(caps({ energyFromPower: 1 })).toBe(false);
  });
});
