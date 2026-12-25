import { describe, expect, it } from "bun:test";
import { startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
} from "./stationHarness";

/**
 * OCPP 1.6 §3.7: "the Charge Point MUST queue any transaction-related
 * messages that it would have sent to the Central System" while it cannot
 * send them; §4.2.1 lets a station take transactions before its boot is
 * Accepted. A transaction started and stopped while the boot is Pending
 * reaches the Central System once a later boot is Accepted: its
 * StartTransaction.req first, then the StopTransaction.req carrying the id
 * the StartTransaction.conf assigned.
 */

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe("OCPP 1.6 transaction messages while the boot is Pending", () => {
  it("queues StartTransaction and StopTransaction and replays them after an Accepted boot", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-PENDING-TXQ", "OCPP-1.6J", {
      bootStatus: "Pending",
    });
    const stopAnswering = answerEverythingElse(csms, [
      "StartTransaction",
      "StopTransaction",
    ]);
    try {
      await sleep(50);
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      void cp.startTransaction("TAG-Q", 1);
      await sleep(50);
      cp.stopTransaction(1, "Local");
      await sleep(50);
      expect(csms.received.some(callOf("StartTransaction"))).toBe(false);

      csms.send([
        2,
        "trigger-boot",
        "TriggerMessage",
        { requestedMessage: "BootNotification" },
      ]);
      await csms.waitForFrame(
        (f) =>
          callOf("BootNotification")(f) &&
          callsOf(csms, "BootNotification").length === 2,
      );
      const boot = callsOf(csms, "BootNotification")[1];
      csms.replyCallResult(boot[1] as string, {
        status: "Accepted",
        currentTime: "2026-09-17T00:00:00.000Z",
        interval: 300,
      });

      const start = await csms.waitForCall("StartTransaction");
      expect(start.payload).toMatchObject({ connectorId: 1, idTag: "TAG-Q" });
      csms.replyCallResult(start.messageId, {
        transactionId: 901,
        idTagInfo: { status: "Accepted" },
      });
      const stop = await csms.waitForCall("StopTransaction");
      expect(stop.payload).toMatchObject({ transactionId: 901 });
      csms.replyCallResult(stop.messageId, {});
      await sleep(50);
      expect(callsOf(csms, "StartTransaction")).toHaveLength(1);
      expect(callsOf(csms, "StopTransaction")).toHaveLength(1);
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });
});
