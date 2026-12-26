import { describe, expect, it } from "bun:test";
import { ScaledClock, realClock } from "../../../shared/clock";
import { startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  stationFor,
} from "./stationHarness";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/**
 * A daemon run with `--time-scale` hands ONE clock to every station: the same
 * instant is the same time on every wire, and the energy a session delivers is
 * the power integrated over simulated, not wall, time.
 */
const ORIGIN = Date.parse("2031-02-03T04:05:06.000Z");
const SCALE = 240;

async function bootAt(csms: MockCsms, clock: ScaledClock): Promise<number> {
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: new Date(clock.now()).toISOString(),
    interval: 300,
  });
  const status = await csms.waitForFrame(callOf("StatusNotification"));
  return Date.parse((status[3] as { timestamp: string }).timestamp);
}

describe("one shared simulated clock", () => {
  it("two stations stamp simultaneous events within a tick of each other", async () => {
    const csmsA = startMockCsms();
    const csmsB = startMockCsms();
    const clock = new ScaledClock(SCALE, realClock, ORIGIN);
    const first = stationFor(csmsA, "CP-SHARED-A", "OCPP-2.0.1", { clock });
    // Stations of a daemon are created at different moments.
    await new Promise((r) => setTimeout(r, 700));
    const second = stationFor(csmsB, "CP-SHARED-B", "OCPP-2.0.1", { clock });
    try {
      // The station clocks themselves: read back to back they agree to within
      // a few wall milliseconds (x240), not by the 700 ms creation gap
      // (168 s of station time) that one clock per station gave.
      const a = first.nowDate().getTime();
      const b = second.nowDate().getTime();
      expect(Math.abs(a - b)).toBeLessThan(5 * SCALE);

      // And on the wire: both connect now, each StatusNotification carries the
      // station's time at that moment.
      first.connect();
      second.connect();
      const [stampA, stampB] = await Promise.all([
        bootAt(csmsA, clock),
        bootAt(csmsB, clock),
      ]);
      expect(stampA).toBeGreaterThanOrEqual(ORIGIN);
      expect(Math.abs(stampA - stampB)).toBeLessThan(250 * SCALE);
      expect(Math.abs(stampA - clock.now())).toBeLessThan(500 * SCALE);
    } finally {
      first.disconnect();
      second.disconnect();
      await csmsA.stop();
      await csmsB.stop();
    }
  }, 20_000);
});

describe("a sped-up session", () => {
  it("delivers energy = power integrated over simulated time", async () => {
    const csms = startMockCsms();
    const clock = new ScaledClock(600, realClock, ORIGIN);
    const cp = await bootedChargePoint(csms, "CP-ENERGY", "OCPP-2.0.1", {
      clock,
    });
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    const stopAnswering = answerEverythingElse(csms, []);
    try {
      // The register integrates the reported power (E = integral of P dt):
      // opt-in `meter.energyFromPower`, the quantity this test checks.
      cp.getConnector(1)!.setMeterRealism({ energyFromPower: true });
      cp.evPlugIn(1);
      await cp.startTransaction("TAG-E", 1);
      await csms.waitForFrame(callOf("TransactionEvent"));
      cp.updateConnectorStatus(1, OCPPStatus.Charging);
      const connector = cp.getConnector(1)!;
      const startedAt = clock.now();
      const startWh = connector.meterValue;
      await new Promise((r) => setTimeout(r, 600));
      const simulatedH = (clock.now() - startedAt) / 3_600_000;
      const powerW = connector.operatingPoint().acceptedW;
      const deliveredWh = connector.meterValue - startWh;
      expect(powerW).toBeGreaterThan(0);
      // 600 wall ms at x600 is 6 simulated minutes.
      expect(simulatedH).toBeGreaterThan(0.09);
      expect(deliveredWh).toBeGreaterThan(0.85 * powerW * simulatedH);
      expect(deliveredWh).toBeLessThan(1.15 * powerW * simulatedH);
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  }, 20_000);
});
