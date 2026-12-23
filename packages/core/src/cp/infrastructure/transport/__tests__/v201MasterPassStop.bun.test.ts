import { describe, it, expect } from "bun:test";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

// OCPP 2.0.1 Part 2 C16 (Stop Transaction with a Master Pass), station
// without a UI: a presented token whose groupId is AuthCtrlr.MasterPassGroupId
// stops all ongoing transactions (C16.FR.02, as E07) with
// transactionInfo.stoppedReason MasterPass (C16.FR.08), and starts none
// (C16.FR.03). CSMS test cases TC_C_47_CSMS .. TC_C_49_CSMS.

type TxEvent = {
  eventType?: string;
  triggerReason?: string;
  evse?: { id?: number };
  transactionInfo?: { stoppedReason?: string };
};

const txEvent = (frame: OcppFrame): TxEvent | null =>
  frame[0] === 2 && frame[2] === "TransactionEvent"
    ? (frame[3] as TxEvent)
    : null;

const endedFrame = (frame: OcppFrame): boolean =>
  txEvent(frame)?.eventType === "Ended";

async function expectNoFrame(
  csms: MockCsms,
  pred: (frame: OcppFrame) => boolean,
): Promise<void> {
  try {
    const frame = await csms.waitForFrame(pred, 300);
    throw new Error(`Unexpected frame: ${JSON.stringify(frame)}`);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Timed out waiting for frame"
    ) {
      return;
    }
    throw error;
  }
}

async function bootedStation(
  csms: MockCsms,
  id: string,
  connectors: number,
): Promise<ChargePoint> {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    connectors,
    csms.url,
    null,
    null,
    null,
    {},
    [],
    "OCPP-2.0.1",
    {},
  );
  cp.events.on("error", () => undefined);
  cp.connect();
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-06-24T00:00:00.000Z",
    interval: 300,
  });
  await csms.waitForFrame(
    (frame) =>
      frame[0] === 2 &&
      frame[2] === "StatusNotification" &&
      (frame[3] as { evseId?: number }).evseId === connectors,
  );
  return cp;
}

/** Answer every TransactionEvent so the station's queue keeps moving. */
function ackTransactionEvents(csms: MockCsms): () => void {
  const answered = new Set<string>();
  const timer = setInterval(() => {
    for (const frame of csms.received) {
      const id = frame[1] as string;
      if (frame[0] !== 2 || frame[2] !== "TransactionEvent") continue;
      if (answered.has(id)) continue;
      answered.add(id);
      csms.replyCallResult(id, {});
    }
  }, 10);
  return () => clearInterval(timer);
}

const answeredAuthorizes = new Set<string>();

/** The next Authorize CALL not answered yet. */
async function nextAuthorize(csms: MockCsms): Promise<string> {
  const frame = await csms.waitForFrame(
    (f) =>
      f[0] === 2 &&
      f[2] === "Authorize" &&
      !answeredAuthorizes.has(f[1] as string),
  );
  const id = frame[1] as string;
  answeredAuthorizes.add(id);
  return id;
}

async function presentToken(
  cp: ChargePoint,
  csms: MockCsms,
  tag: string,
  connectorId: number,
  group?: string,
): Promise<{ started: boolean }> {
  const start = cp.startTransaction(tag, connectorId);
  const authId = await nextAuthorize(csms);
  csms.replyCallResult(authId, {
    idTokenInfo: {
      status: "Accepted",
      ...(group ? { groupIdToken: { idToken: group, type: "Central" } } : {}),
    },
  });
  return start;
}

async function runningOn(
  cp: ChargePoint,
  csms: MockCsms,
  tag: string,
  connectorId: number,
): Promise<void> {
  const outcome = await presentToken(cp, csms, tag, connectorId);
  expect(outcome.started).toBe(true);
  await csms.waitForFrame(
    (frame) =>
      txEvent(frame)?.eventType === "Started" &&
      txEvent(frame)?.evse?.id === connectorId,
  );
}

describe("OCPP 2.0.1 C16: stop transactions with a master pass", () => {
  it("stops every ongoing transaction with stoppedReason MasterPass when the token is presented at a busy connector", async () => {
    const csms = startMockCsms();
    const stopAcks = ackTransactionEvents(csms);
    const cp = await bootedStation(csms, "CP201-MP-STOP-ALL", 2);
    try {
      cp.configuration.applyChange("MasterPassGroupId", "MASTER");
      await runningOn(cp, csms, "DRIVER-1", 1);
      await runningOn(cp, csms, "DRIVER-2", 2);

      const outcome = await presentToken(cp, csms, "OFFICER-1", 1, "MASTER");
      expect(outcome.started).toBe(false);

      const first = txEvent(await csms.waitForFrame(endedFrame));
      const second = txEvent(
        await csms.waitForFrame(
          (frame) =>
            endedFrame(frame) && txEvent(frame)?.evse?.id !== first?.evse?.id,
        ),
      );
      for (const ended of [first, second]) {
        expect(ended?.transactionInfo?.stoppedReason).toBe("MasterPass");
        expect(ended?.triggerReason).toBe("StopAuthorized");
      }
      expect(cp.getConnector(1)?.hasRunningTransaction).toBe(false);
      expect(cp.getConnector(2)?.hasRunningTransaction).toBe(false);
    } finally {
      stopAcks();
      cp.disconnect();
      await csms.stop();
    }
  });

  it("stops the ongoing transactions and starts none when the token is presented at a free connector", async () => {
    const csms = startMockCsms();
    const stopAcks = ackTransactionEvents(csms);
    const cp = await bootedStation(csms, "CP201-MP-STOP-FREE", 2);
    try {
      cp.configuration.applyChange("MasterPassGroupId", "MASTER");
      await runningOn(cp, csms, "DRIVER-1", 1);

      const outcome = await presentToken(cp, csms, "OFFICER-1", 2, "MASTER");
      expect(outcome.started).toBe(false);
      const ended = txEvent(await csms.waitForFrame(endedFrame));
      expect(ended?.evse?.id).toBe(1);
      expect(ended?.transactionInfo?.stoppedReason).toBe("MasterPass");
      expect(cp.getConnector(2)?.transaction ?? null).toBeNull();
    } finally {
      stopAcks();
      cp.disconnect();
      await csms.stop();
    }
  });

  it("leaves the transactions alone for a token of another group", async () => {
    const csms = startMockCsms();
    const stopAcks = ackTransactionEvents(csms);
    const cp = await bootedStation(csms, "CP201-MP-OTHER", 1);
    try {
      cp.configuration.applyChange("MasterPassGroupId", "MASTER");
      await runningOn(cp, csms, "DRIVER-1", 1);

      const outcome = await presentToken(cp, csms, "DRIVER-9", 1, "FLEET");
      expect(outcome.started).toBe(false);
      await expectNoFrame(csms, endedFrame);
      expect(cp.getConnector(1)?.hasRunningTransaction).toBe(true);
    } finally {
      stopAcks();
      cp.disconnect();
      await csms.stop();
    }
  });

  it("sends no Authorize for a duplicate start while no master pass is configured", async () => {
    const csms = startMockCsms();
    const stopAcks = ackTransactionEvents(csms);
    const cp = await bootedStation(csms, "CP201-MP-UNSET", 1);
    try {
      await runningOn(cp, csms, "DRIVER-1", 1);
      const outcome = await cp.startTransaction("DRIVER-9", 1);
      expect(outcome.started).toBe(false);
      await expectNoFrame(
        csms,
        (frame) =>
          frame[0] === 2 &&
          frame[2] === "Authorize" &&
          !answeredAuthorizes.has(frame[1] as string),
      );
    } finally {
      stopAcks();
      cp.disconnect();
      await csms.stop();
    }
  });
});
