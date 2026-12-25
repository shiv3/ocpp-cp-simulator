import { describe, expect, it } from "bun:test";
import { answerTo, startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
} from "./stationHarness";

/**
 * OCPP 1.6 §4.2: "While in pending state, the following Central System
 * initiated messages are not allowed: RemoteStartTransaction.req and
 * RemoteStopTransaction.req". A Pending station answers them Rejected and
 * starts or stops nothing.
 */

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

describe("OCPP 1.6 remote start / stop while the boot is Pending", () => {
  it("answers RemoteStartTransaction Rejected and starts nothing", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-PENDING-RS", "OCPP-1.6J", {
      bootStatus: "Pending",
    });
    try {
      await sleep(50);
      csms.send([
        2,
        "rs-pending",
        "RemoteStartTransaction",
        { idTag: "T1", connectorId: 1 },
      ]);
      const answer = await csms.waitForFrame(answerTo("rs-pending"));

      expect(answer[2]).toEqual({ status: "Rejected" });
      await sleep(100);
      expect(cp.getConnector(1)?.transaction ?? null).toBeNull();
      expect(csms.received.some(callOf("StartTransaction"))).toBe(false);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("answers RemoteStopTransaction Rejected and keeps the running transaction", async () => {
    // Accepted, a transaction runs, then a triggered BootNotification is
    // answered Pending (errata 3.35 describes the case).
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-PENDING-RST", "OCPP-1.6J");
    const stopAnswering = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      void cp.startTransaction("T2", 1);
      const start = await csms.waitForCall("StartTransaction");
      csms.replyCallResult(start.messageId, {
        transactionId: 77,
        idTagInfo: { status: "Accepted" },
      });
      await until(() => cp.getConnector(1)?.transaction?.id === 77, "id 77");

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
        status: "Pending",
        currentTime: "2026-09-17T00:00:00.000Z",
        interval: 300,
      });
      await until(() => !cp.bootAccepted, "the Pending boot");

      csms.send([
        2,
        "rst-pending",
        "RemoteStopTransaction",
        { transactionId: 77 },
      ]);
      const answer = await csms.waitForFrame(answerTo("rst-pending"));

      expect(answer[2]).toEqual({ status: "Rejected" });
      expect(cp.getConnector(1)?.transaction?.id).toBe(77);
      expect(cp.getConnector(1)?.transaction?.stopTime ?? null).toBeNull();
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });
});
