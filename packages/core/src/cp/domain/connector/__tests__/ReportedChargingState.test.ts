import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChargePoint } from "../../charge-point/__tests__/chargePointFixtures";
import { reportedChargingState } from "../connectorFacts";

// OCPP 2.0.1 ChargingStateEnumType: EVConnected means the EV is connected,
// Idle means the EV is not connected (or the EVSE offers no energy). A
// transaction begun by its token with no cable plugged in reports Idle.

describe("chargingState reported for a transaction (2.x)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is Idle for a transaction without a cable", async () => {
    const cp = makeChargePoint({
      ocppVersion: "OCPP-2.0.1",
      connectorCount: 1,
    });
    cp.onBootNotificationResult({
      status: "Accepted",
      interval: 0,
      currentTime: new Date().toISOString(),
    });
    await vi.advanceTimersByTimeAsync(0);
    const connector = cp.getConnector(1)!;
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await cp.startTransaction("TAG", 1);
    expect(connector.hasRunningTransaction).toBe(true);
    expect(reportedChargingState(connector.record)).toBe("Idle");
  });
});
