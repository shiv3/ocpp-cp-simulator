import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChargePoint } from "../ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../types/OcppTypes";
import type { Transaction } from "../../connector/Transaction";

/**
 * #1046: on 2.x the transaction-end history (`SampledDataCtrlr.TxEndedInterval`)
 * is recorded by a timer of its own, one per running transaction, not on the
 * meter-value tick (E06.FR.11, TC_J_10: equal spacing).
 */
const T0 = Date.UTC(2030, 0, 1, 0, 0, 0);
const POWER = "Power.Active.Import";

function station(version = "OCPP-2.0.1"): ChargePoint {
  const cp = createChargePoint(
    "CP-TXENDED",
    DefaultBootNotification,
    1,
    "ws://csms.example/ocpp",
    null,
    null,
    null,
    {},
    [],
    version,
    {},
  );
  cp.events.on("error", () => undefined);
  return cp;
}

function startTransaction(cp: ChargePoint): void {
  cp.getConnector(1)!.beginTransaction({
    id: 5,
    connectorId: 1,
    tagId: "TAG",
    meterStart: 0,
    meterStop: null,
    startTime: new Date(T0),
    stopTime: null,
    meterSent: false,
  } as Transaction);
}

const history = (cp: ChargePoint) =>
  (cp.getConnector(1)!.transaction?.txEndedSamples ?? []).filter(
    (e) => e.kind === "periodic",
  );
const stamps = (cp: ChargePoint) =>
  history(cp).map((e) => Date.parse(e.timestamp) - T0);

function configured(version?: string): ChargePoint {
  const cp = station(version);
  cp.configuration.applyChange("StopTxnSampledData", POWER);
  cp.configuration.applyChange("TxEndedInterval", "90");
  return cp;
}

afterEach(() => vi.useRealTimers());

describe("2.x TxEndedInterval history timer (#1046)", () => {
  it("records every interval, whatever the meter tick (60 s tick, 90 s interval)", () => {
    vi.useFakeTimers({ now: T0 });
    const cp = configured();
    cp.configuration.applyChange("MeterValueSampleInterval", "60");
    startTransaction(cp);
    vi.advanceTimersByTime(400_000);
    expect(stamps(cp)).toEqual([90_000, 180_000, 270_000, 360_000]);
    cp.dispose();
  });

  it("records with sendMeterValues off and without any meter tick", () => {
    vi.useFakeTimers({ now: T0 });
    const cp = configured();
    cp.configuration.applyChange("MeterValueSampleInterval", "0");
    startTransaction(cp);
    vi.advanceTimersByTime(200_000);
    expect(stamps(cp)).toEqual([90_000, 180_000]);
    cp.dispose();
  });

  it("the meter tick itself records nothing on 2.x", () => {
    vi.useFakeTimers({ now: T0 });
    const cp = configured();
    cp.configuration.applyChange("TxEndedInterval", "0");
    startTransaction(cp);
    cp.configuration.applyChange("TxEndedInterval", "90");
    vi.setSystemTime(T0 + 500_000);
    cp.sendScheduledMeterValue(1);
    expect(history(cp)).toHaveLength(0);
    cp.dispose();
  });

  it("an interval of 0 arms no timer; a change re-arms from the change", () => {
    vi.useFakeTimers({ now: T0 });
    const cp = station();
    cp.configuration.applyChange("StopTxnSampledData", POWER);
    startTransaction(cp);
    vi.advanceTimersByTime(100_000);
    expect(history(cp)).toHaveLength(0);
    cp.configuration.applyChange("TxEndedInterval", "30");
    vi.advanceTimersByTime(95_000);
    expect(stamps(cp)).toEqual([130_000, 160_000, 190_000]);
    // A new interval starts the grid over from the change instant.
    cp.configuration.applyChange("TxEndedInterval", "50");
    vi.advanceTimersByTime(110_000);
    expect(stamps(cp)).toEqual([130_000, 160_000, 190_000, 245_000, 295_000]);
    cp.configuration.applyChange("TxEndedInterval", "0");
    vi.advanceTimersByTime(200_000);
    expect(history(cp)).toHaveLength(5);
    cp.dispose();
  });

  it("stops when the transaction ends or the connector is removed", () => {
    vi.useFakeTimers({ now: T0 });
    const cp = configured();
    startTransaction(cp);
    vi.advanceTimersByTime(100_000);
    expect(history(cp)).toHaveLength(1);
    cp.getConnector(1)!.patchTransaction({ stopTime: new Date() });
    vi.advanceTimersByTime(300_000);
    expect(history(cp)).toHaveLength(1);

    const other = configured();
    startTransaction(other);
    const before = vi.getTimerCount();
    other.removeConnector(1);
    expect(vi.getTimerCount()).toBeLessThan(before);
    cp.dispose();
    other.dispose();
  });

  it("a restored transaction keeps the grid of its last entry", () => {
    vi.useFakeTimers({ now: T0 });
    const first = configured();
    startTransaction(first);
    vi.advanceTimersByTime(100_000);
    const snapshot = first.getConnector(1)!.snapshotRuntime();
    first.dispose();

    // The daemon was down until 130 s; the restored station carries on at the
    // next grid instant of the last entry (180 s), not 90 s after the restart.
    vi.setSystemTime(T0 + 130_000);
    const second = configured();
    second.getConnector(1)!.restoreRuntimeSnapshot(snapshot);
    vi.advanceTimersByTime(100_000);
    expect(stamps(second)).toEqual([90_000, 180_000]);
    second.dispose();
  });

  it("the restore anchor is the last periodic entry even when an override rewrote its context", () => {
    vi.useFakeTimers({ now: T0 });
    const first = configured();
    first.getConnector(1)!.setMeterRealism({
      sampledValues: [{ measurand: POWER, set: { context: "Other" } }],
    });
    startTransaction(first);
    vi.advanceTimersByTime(100_000);
    const snapshot = first.getConnector(1)!.snapshotRuntime();
    first.dispose();

    vi.setSystemTime(T0 + 130_000);
    const second = configured();
    second.getConnector(1)!.restoreRuntimeSnapshot(snapshot);
    vi.advanceTimersByTime(100_000);
    expect(stamps(second)).toEqual([90_000, 180_000]);
    second.dispose();
  });

  it("OCPP 1.6 is unchanged: no timer, the tick records", () => {
    vi.useFakeTimers({ now: T0 });
    const cp = configured("OCPP-1.6J");
    cp.configuration.applyChange("MeterValueSampleInterval", "0");
    startTransaction(cp);
    vi.advanceTimersByTime(400_000);
    expect(history(cp)).toHaveLength(0);
    cp.sendScheduledMeterValue(1);
    expect(history(cp)).toHaveLength(1);
    cp.dispose();
  });
});
