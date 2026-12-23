import { afterEach, describe, expect, it, vi } from "vitest";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import { cancelIfCancellable } from "../cancellable";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import {
  DefaultBootNotification,
  OCPPStatus,
} from "../../../domain/types/OcppTypes";

function newChargePoint(): ChargePoint {
  const cp = createChargePoint(
    "CP-cancellable-waits",
    DefaultBootNotification,
    1,
    "ws://127.0.0.1:9/",
    null,
    null,
    null,
    {},
    [],
    "OCPP-1.6J",
    {},
  );
  cp.events.on("error", () => undefined);
  return cp;
}

// #240: a retried wait is withdrawn and armed again, so the status and
// reservation waits must release their listener (and poll) when cancelled.
describe("ScenarioRuntime cancellable status / reservation waits (#240)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("withdraws the statusChange listener of a cancelled status wait", () => {
    const chargePoint = newChargePoint();
    const connector = chargePoint.getConnector(1)!;
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint,
      connector,
    });
    const baseline = connector.events.listenerCount("statusChange");

    const wait = callbacks.onWaitForStatus!(OCPPStatus.Charging);
    expect(connector.events.listenerCount("statusChange")).toBe(baseline + 1);

    cancelIfCancellable(wait);
    expect(connector.events.listenerCount("statusChange")).toBe(baseline);
  });

  it("withdraws the listener and the poll of a cancelled reservation wait", () => {
    vi.useFakeTimers();
    const chargePoint = newChargePoint();
    const connector = chargePoint.getConnector(1)!;
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint,
      connector,
    });
    const baseline = connector.events.listenerCount("statusChange");
    const timersBefore = vi.getTimerCount();

    const wait = callbacks.onWaitForReservation!();
    expect(connector.events.listenerCount("statusChange")).toBe(baseline + 1);
    expect(vi.getTimerCount()).toBe(timersBefore + 1);

    cancelIfCancellable(wait);
    expect(connector.events.listenerCount("statusChange")).toBe(baseline);
    expect(vi.getTimerCount()).toBe(timersBefore);
  });

  it("withdraws the listeners and the timeout of a cancelled meter value wait (CODE-S07)", () => {
    vi.useFakeTimers();
    const chargePoint = newChargePoint();
    const connector = chargePoint.getConnector(1)!;
    connector.beginTransaction({
      id: 7,
      connectorId: 1,
      tagId: "TAG",
      meterStart: 0,
      meterStop: null,
      startTime: new Date("2026-01-01T00:00:00.000Z"),
      stopTime: null,
      meterSent: false,
    });
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint,
      connector,
    });
    const meterBaseline = connector.events.listenerCount("meterValueChange");
    const txBaseline = connector.events.listenerCount("transactionChange");
    const timersBefore = vi.getTimerCount();

    const wait = callbacks.onWaitForMeterValue!(10_000, 600);
    wait.catch(() => undefined);
    expect(connector.events.listenerCount("meterValueChange")).toBe(
      meterBaseline + 1,
    );
    expect(vi.getTimerCount()).toBe(timersBefore + 1);

    cancelIfCancellable(wait);
    expect(connector.events.listenerCount("meterValueChange")).toBe(
      meterBaseline,
    );
    expect(connector.events.listenerCount("transactionChange")).toBe(
      txBaseline,
    );
    expect(vi.getTimerCount()).toBe(timersBefore);
  });

  it("a cancelled delay clears its timer (CODE-S08)", () => {
    vi.useFakeTimers();
    const chargePoint = newChargePoint();
    const connector = chargePoint.getConnector(1)!;
    const callbacks = createScenarioExecutorCallbacks({
      chargePoint,
      connector,
    });
    const timersBefore = vi.getTimerCount();
    const delay = callbacks.onDelay!(3600);
    expect(vi.getTimerCount()).toBe(timersBefore + 1);
    cancelIfCancellable(delay);
    expect(vi.getTimerCount()).toBe(timersBefore);
  });
});
