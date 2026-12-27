import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification, OCPPStatus } from "../../types/OcppTypes";

/**
 * #1691: a vehicle goes on charging while the connection to the CSMS is lost
 * (1.6 §3.5), so `meter.energyFromPower` goes on counting. Without power there
 * is nothing to count.
 */

const built: ChargePoint[] = [];

/** A station that charges with 36 kW: 10 Wh in every second. */
async function charging(version: string): Promise<ChargePoint> {
  vi.useFakeTimers({ now: Date.UTC(2030, 0, 1) });
  const cp = createChargePoint(
    "cp-1691",
    DefaultBootNotification,
    1,
    "ws://127.0.0.1:9/",
    null,
    null,
    null,
    {},
    [],
    version,
    {},
  );
  built.push(cp);
  cp.events.on("error", () => undefined);
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const connector = cp.getConnector(1)!;
  connector.setMeterRealism({ energyFromPower: true });
  connector.evSettings = {
    ...connector.evSettings,
    maxChargingPowerKw: 36,
    currentType: "DC",
  };
  await cp.startTransaction("TAG-1", 1);
  cp.updateConnectorStatus(1, OCPPStatus.Charging);
  vi.advanceTimersByTime(10_000);
  return cp;
}

describe.each(["OCPP-1.6J", "OCPP-2.0.1"])("energy while offline, %s", (v) => {
  afterEach(() => {
    for (const cp of built.splice(0)) cp.dispose();
    vi.useRealTimers();
  });

  it("a lost connection does not stop the register", async () => {
    const cp = await charging(v);
    cp.disconnect();
    vi.advanceTimersByTime(60_000);
    expect(cp.getConnector(1)!.meterValue).toBe(700);
  });

  it("a lost power supply does", async () => {
    const cp = await charging(v);
    cp.powerLoss();
    vi.advanceTimersByTime(40_000);
    expect(cp.getConnector(1)!.meterValue).toBe(100);
  });
});
