import { describe, expect, it } from "bun:test";
import type { StopTransactionRequest as StopTransactionRequestV16 } from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { TransactionEventRequest as TransactionEventRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/**
 * #488 — a WebSocket close does not end a running transaction, on 1.6
 * (§3.7: the station queues its transaction-related messages while offline)
 * or on 2.x (E11: the transaction continues). No configuration key ends a
 * transaction on connection loss, and the simulator offers none.
 *
 * #528: on 2.x a TransactionEvent produced while offline is queued and
 * replayed after the next Boot Accepted with `offline: true`
 * (E11.FR.01/FR.02), with the seqNo it was built with.
 */

const RECONNECT_TIMEOUT_MS = 10_000;

function closedOnce(cp: ChargePoint): Promise<unknown> {
  return new Promise((resolve) => cp.events.once("disconnected", resolve));
}

/** The charge point is connected again. OCPP 2.x sends no BootNotification on
 *  a reconnect after a connection loss (OCPP-J 2.0.1 §5.4, #702). */
async function waitOnline(cp: ChargePoint): Promise<void> {
  const deadline = Date.now() + RECONNECT_TIMEOUT_MS;
  while (!cp.isOnline()) {
    if (Date.now() > deadline) throw new Error("not reconnected in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Answer the BootNotification of the next connection. */
async function acceptNextBoot(csms: MockCsms): Promise<void> {
  const bootsBefore = csms.received.filter(callOf("BootNotification")).length;
  const boot = await csms.waitForFrame(
    (frame) =>
      callOf("BootNotification")(frame) &&
      csms.received.filter(callOf("BootNotification")).indexOf(frame) >=
        bootsBefore,
    RECONNECT_TIMEOUT_MS,
  );
  csms.replyCallResult(boot[1] as string, {
    status: "Accepted",
    currentTime: "2026-10-29T00:05:00.000Z",
    interval: 300,
  });
}

const indexAfter = (csms: MockCsms, after: number) => (frame: OcppFrame) =>
  csms.received.indexOf(frame) > after;

describe("Transaction across a WebSocket close (#488)", () => {
  it("1.6: the transaction keeps running and a StopTransaction produced offline is replayed after reconnect", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-TX-CLOSE", "OCPP-1.6J");
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    const stopAnswering = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      cp.startTransaction("TAG-CLOSE", 1);
      const start = await csms.waitForCall("StartTransaction");
      csms.replyCallResult(start.messageId, {
        transactionId: 9488,
        idTagInfo: { status: "Accepted" },
      });
      await csms.waitForFrame(
        (frame) =>
          callOf("StatusNotification")(frame) &&
          (frame[3] as { status?: string }).status === "Charging",
      );

      const closed = closedOnce(cp);
      csms.closeCurrentConnection(1011);
      await closed;

      const connector = cp.getConnector(1);
      expect(connector?.hasRunningTransaction).toBe(true);
      expect(connector?.transaction?.id).toBe(9488);

      // Produced while offline: queued, not lost.
      const beforeStop = csms.received.length - 1;
      cp.stopTransaction(1);

      await acceptNextBoot(csms);
      const replayed = await csms.waitForFrame(
        (frame) =>
          callOf("StopTransaction")(frame) &&
          indexAfter(csms, beforeStop)(frame),
        RECONNECT_TIMEOUT_MS,
      );
      expect((replayed[3] as StopTransactionRequestV16).transactionId).toBe(
        9488,
      );
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  }, 20_000);

  it("2.0.1: the transaction keeps running and its Ended event after reconnect carries the same transaction id", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP201-TX-CLOSE", "OCPP-2.0.1");
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    const stopAnswering = answerEverythingElse(csms, []);
    try {
      await cp.startTransaction("TAG-CLOSE", 1);
      const started = (
        await csms.waitForFrame(
          (frame) =>
            callOf("TransactionEvent")(frame) &&
            (frame[3] as TransactionEventRequestV201).eventType === "Started",
        )
      )[3] as TransactionEventRequestV201;
      cp.updateConnectorStatus(1, OCPPStatus.Charging);

      const closed = closedOnce(cp);
      csms.closeCurrentConnection(1011);
      await closed;

      expect(cp.getConnector(1)?.hasRunningTransaction).toBe(true);

      await waitOnline(cp);
      expect(csms.received.filter(callOf("BootNotification"))).toHaveLength(1);
      expect(cp.getConnector(1)?.hasRunningTransaction).toBe(true);

      cp.stopTransaction(1);
      const ended = (
        await csms.waitForFrame(
          (frame) =>
            callOf("TransactionEvent")(frame) &&
            (frame[3] as TransactionEventRequestV201).eventType === "Ended",
          RECONNECT_TIMEOUT_MS,
        )
      )[3] as TransactionEventRequestV201;
      expect(ended.transactionInfo.transactionId).toBe(
        started.transactionInfo.transactionId,
      );
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  }, 20_000);

  for (const version of ["OCPP-2.0.1", "OCPP-2.1"] as const) {
    it(`${version}: an Ended event produced offline is replayed after the reconnect with offline=true (#528, #702)`, async () => {
      const csms = startMockCsms();
      const cp = await bootedChargePoint(csms, `CP-528-${version}`, version);
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      const stopAnswering = answerEverythingElse(csms, []);
      try {
        await cp.startTransaction("TAG-CLOSE", 1);
        const started = (
          await csms.waitForFrame(
            (frame) =>
              callOf("TransactionEvent")(frame) &&
              (frame[3] as TransactionEventRequestV201).eventType === "Started",
          )
        )[3] as TransactionEventRequestV201;

        const closed = closedOnce(cp);
        csms.closeCurrentConnection(1011);
        await closed;

        // Produced while offline: queued, not lost (E11.FR.01).
        const beforeStop = csms.received.length - 1;
        cp.stopTransaction(1);

        await waitOnline(cp);
        const ended = (
          await csms.waitForFrame(
            (frame) =>
              callOf("TransactionEvent")(frame) &&
              (frame[3] as TransactionEventRequestV201).eventType === "Ended" &&
              indexAfter(csms, beforeStop)(frame),
            RECONNECT_TIMEOUT_MS,
          )
        )[3] as TransactionEventRequestV201;
        expect(ended.offline).toBe(true);
        expect(ended.transactionInfo.transactionId).toBe(
          started.transactionInfo.transactionId,
        );
        expect(ended.seqNo).toBeGreaterThan(started.seqNo);
        expect(started.offline).toBeUndefined();
      } finally {
        stopAnswering();
        cp.disconnect();
        await csms.stop();
      }
    }, 20_000);
  }
});
