import { afterEach, describe, expect, it } from "bun:test";

import type { WireFault } from "../../../domain/charge-point/wireFaults";
import { startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";

/**
 * Station quirks shown by the station itself through wire rules, on a real
 * 1.6J transaction: StopTransaction with an id tag longer than 20 characters,
 * with transactionId 0 and a local-offset timestamp, and MeterValues whose
 * timestamp lags the clock.
 */
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function running(faults: WireFault[]) {
  const csms: MockCsms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = await bootedChargePoint(csms, "CP-QUIRKS", "OCPP-1.6J", {
    chargerCapabilities: { connectors: [], faults },
  });
  cleanups.push(() => cp.disconnect());
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  cleanups.push(answerEverythingElse(csms, ["StartTransaction"]));
  void cp.startTransaction("TAG-1", 1);
  const start = await csms.waitForCall("StartTransaction");
  csms.replyCallResult(start.messageId, {
    transactionId: 4711,
    idTagInfo: { status: "Accepted" },
  });
  await csms.waitForFrame(
    (f) =>
      callOf("StatusNotification")(f) &&
      (f[3] as { status?: string }).status === "Charging",
  );
  return { csms, cp };
}

describe("quirks shown by wire rules on a real transaction", () => {
  it("StopTransaction with an id tag over 20 characters, the station's own state unchanged", async () => {
    const { csms, cp } = await running([
      {
        when: { on: "sent:StopTransaction" },
        do: "rewrite",
        set: { idTag: "TAG-0123456789-0123456789" },
      },
    ]);
    cp.stopTransaction(1);
    const stop = await csms.waitForCall("StopTransaction");
    expect((stop.payload as { idTag: string }).idTag).toHaveLength(25);
    expect((stop.payload as { transactionId: number }).transactionId).toBe(
      4711,
    );
    expect(cp.getConnector(1)?.hasRunningTransaction).toBe(false);
  }, 30_000);

  it("StopTransaction with transactionId 0 and a local-offset timestamp", async () => {
    const { csms, cp } = await running([
      {
        when: { on: "sent:StopTransaction" },
        do: "rewrite",
        set: {
          transactionId: 0,
          timestamp: {
            $from: "station.now",
            format: "noFraction",
            utcOffset: "+09:00",
          },
        },
      },
    ]);
    cp.stopTransaction(1);
    const stop = await csms.waitForCall("StopTransaction");
    const body = stop.payload as { transactionId: number; timestamp: string };
    expect(body.transactionId).toBe(0);
    expect(body.timestamp).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/);
  }, 30_000);

  it("MeterValues timestamps lag the clock by 90 seconds", async () => {
    const { csms, cp } = await running([
      {
        when: { on: "sent:MeterValues" },
        do: "rewrite",
        every: true,
        set: {
          "meterValue[0].timestamp": {
            $from: "station.now",
            offsetSeconds: -90,
          },
        },
      },
    ]);
    const before = Date.now();
    cp.sendMeterValue(1);
    const mv = await csms.waitForCall("MeterValues");
    const stamp = Date.parse(
      (mv.payload as { meterValue: { timestamp: string }[] }).meterValue[0]!
        .timestamp,
    );
    await sleep(0);
    expect(before - stamp).toBeGreaterThan(85_000);
    expect(before - stamp).toBeLessThan(95_000);
  }, 30_000);
});
