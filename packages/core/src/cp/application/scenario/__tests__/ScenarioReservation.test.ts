import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScenarioExecutorCallbacks } from "../ScenarioRuntime";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import type { Transaction } from "../../../domain/connector/Transaction";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { makeChargePoint } from "../../../domain/charge-point/__tests__/chargePointFixtures";

// The reserveNow and cancelReservation nodes go through the same rules as the
// CSMS's ReserveNow and CancelReservation (1.6 §5.13, §5.2).

function station(version: string): ChargePoint {
  const cp = makeChargePoint({ ocppVersion: version, connectorCount: 1 });
  cp.onBootNotificationResult({
    status: "Accepted",
    interval: 0,
    currentTime: new Date().toISOString(),
  });
  return cp;
}

const callbacksOf = (cp: ChargePoint) =>
  createScenarioExecutorCallbacks({
    chargePoint: cp,
    connector: cp.getConnector(1)!,
  });

describe.each(["OCPP-1.6J", "OCPP-2.0.1"])(
  "scenario reservation nodes (%s)",
  (version) => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reserveNow leaves a connector with a running transaction alone, as ReserveNow answers Occupied", async () => {
      const cp = station(version);
      const connector = cp.getConnector(1)!;
      connector.beginTransaction({
        id: 7,
        connectorId: 1,
        tagId: "TAG",
        meterStart: 0,
        meterStop: null,
        startTime: new Date(),
        stopTime: null,
        meterSent: false,
      } as Transaction);
      cp.updateConnectorStatus(1, OCPPStatus.Charging);

      await callbacksOf(cp).onReserveNow?.(15, "TAG-R", undefined, 42);
      await vi.advanceTimersByTimeAsync(0);

      expect(connector.status).toBe(OCPPStatus.Charging);
      expect(cp.reservationManager.hasReservationOn(1)).toBe(false);
    });

    it("cancelReservation gives the connector the status of a free one, Preparing with a cable in", async () => {
      const cp = station(version);
      const callbacks = callbacksOf(cp);
      await callbacks.onReserveNow?.(15, "TAG-R", undefined, 42);
      await vi.advanceTimersByTimeAsync(0);
      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
      cp.evPlugIn(1);

      await callbacks.onCancelReservation?.(42);
      await vi.advanceTimersByTimeAsync(0);

      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Preparing);
    });
  },
);
