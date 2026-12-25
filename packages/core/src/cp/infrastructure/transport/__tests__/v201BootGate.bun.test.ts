import { describe, it, expect } from "bun:test";
import {
  startMockCsms,
  answerTo,
  bootedV201ChargePoint,
  type MockCsms,
  type OcppFrame,
} from "./mockCsms";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

// OCPP 2.0.1 Part 2 B02 / B03: what a station whose BootNotification was
// answered Pending or Rejected may send, and how it answers the CSMS.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bootWith(
  csms: MockCsms,
  status: "Pending" | "Rejected",
  interval: number,
): Promise<ChargePoint> {
  const cp = createChargePoint(
    "CP-BOOT-GATE",
    DefaultBootNotification,
    1,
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
    status,
    currentTime: "2026-12-24T00:00:00.000Z",
    interval,
  });
  await sleep(50);
  return cp;
}

const actions = (csms: MockCsms): string[] =>
  csms.received.filter((f) => f[0] === 2).map((f) => String(f[2]));

describe("OCPP 2.0.1 boot gate (B02 Pending, B03 Rejected)", () => {
  it("B02.FR.02: sends no untriggered CALL while Pending", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Pending", 3600);
    try {
      cp.sendHeartbeat();
      cp.updateConnectorStatus(1, cp.connectors.get(1)!.status);
      await sleep(100);
      expect(actions(csms)).toEqual(["BootNotification"]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B02.FR.02: sends what TriggerMessage and GetBaseReport ask for while Pending", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Pending", 3600);
    try {
      csms.send([
        2,
        "t-1",
        "TriggerMessage",
        { requestedMessage: "Heartbeat" },
      ]);
      await csms.waitForCall("Heartbeat");
      csms.send([
        2,
        "t-2",
        "TriggerMessage",
        {
          requestedMessage: "StatusNotification",
          evse: { id: 1, connectorId: 1 },
        },
      ]);
      await csms.waitForCall("StatusNotification");
      csms.send([
        2,
        "r-1",
        "GetBaseReport",
        { requestId: 7, reportBase: "SummaryInventory" },
      ]);
      await csms.waitForCall("NotifyReport");
      // The trigger scope ends with the answer: a later CALL stays blocked.
      const before = actions(csms).length;
      cp.sendHeartbeat();
      await sleep(100);
      expect(actions(csms).length).toBe(before);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B02.FR.05: answers RequestStartTransaction and RequestStopTransaction Rejected while Pending", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Pending", 3600);
    try {
      csms.send([
        2,
        "s-1",
        "RequestStartTransaction",
        {
          remoteStartId: 1,
          evseId: 1,
          idToken: { idToken: "TAG1", type: "ISO14443" },
        },
      ]);
      const start = await csms.waitForFrame(answerTo("s-1"));
      expect(start[2]).toEqual({ status: "Rejected" });
      csms.send([
        2,
        "s-2",
        "RequestStopTransaction",
        { transactionId: "tx-unknown" },
      ]);
      const stop = await csms.waitForFrame(answerTo("s-2"));
      expect(stop[2]).toEqual({ status: "Rejected" });
      await sleep(150);
      expect(actions(csms)).toEqual(["BootNotification"]);
      expect(cp.connectors.get(1)!.hasRunningTransaction).toBe(false);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B03.FR.02: sends nothing but BootNotification while Rejected, also past the interval", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Rejected", 3600);
    try {
      cp.sendHeartbeat();
      await sleep(100);
      expect(actions(csms)).toEqual(["BootNotification"]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B03.FR.08: answers a CSMS CALL with CALLERROR SecurityError while Rejected", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Rejected", 3600);
    try {
      csms.send([
        2,
        "g-1",
        "GetVariables",
        {
          getVariableData: [
            {
              component: { name: "OCPPCommCtrlr" },
              variable: { name: "HeartbeatInterval" },
            },
          ],
        },
      ]);
      const answer = await csms.waitForFrame(answerTo("g-1"));
      expect(answer[0]).toBe(4);
      expect(answer[2]).toBe("SecurityError");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B02.FR.02: sends the SignCertificate a TriggerMessage asks for while Pending", async () => {
    // The key pair takes a moment: the CALL leaves after an await.
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Pending", 3600);
    try {
      csms.send([
        2,
        "t-1",
        "TriggerMessage",
        { requestedMessage: "SignChargingStationCertificate" },
      ]);
      const answer = await csms.waitForFrame(answerTo("t-1"));
      expect(answer[2]).toEqual({ status: "Accepted" });
      await csms.waitForCall("SignCertificate");
      // One the station sends by itself stays blocked.
      await cp.sendSignCertificate();
      await sleep(100);
      expect(actions(csms)).toEqual(["BootNotification", "SignCertificate"]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("follows the answers from Rejected over Pending to Accepted, each re-sent after its interval", async () => {
    // B03.FR.06 and B02.FR.08 re-send, B03.FR.08 and B02.FR.05 answer.
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Rejected", 1);
    const nextBoot = async (n: number, status: "Pending" | "Accepted") => {
      const boot = await csms.waitForFrame(
        (f) =>
          f[2] === "BootNotification" &&
          csms.received
            .filter((g) => g[2] === "BootNotification")
            .indexOf(f) === n,
        3000,
      );
      csms.replyCallResult(String(boot[1]), {
        status,
        currentTime: "2026-12-24T00:00:00.000Z",
        interval: 1,
      });
      await sleep(50);
    };
    const requestStart = async (id: string) => {
      csms.send([
        2,
        id,
        "RequestStartTransaction",
        {
          remoteStartId: 1,
          evseId: 1,
          idToken: { idToken: "TAG1", type: "ISO14443" },
        },
      ]);
      return await csms.waitForFrame(answerTo(id));
    };
    try {
      expect((await requestStart("s-1"))[2]).toBe("SecurityError");
      await nextBoot(1, "Pending");
      expect((await requestStart("s-2"))[2]).toEqual({ status: "Rejected" });
      expect(actions(csms)).toEqual(["BootNotification", "BootNotification"]);
      await nextBoot(2, "Accepted");
      expect((await requestStart("s-3"))[2]).toMatchObject({
        status: "Accepted",
      });
      await sleep(1300);
      expect(
        actions(csms).filter((a) => a === "BootNotification"),
      ).toHaveLength(3);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("answers as before once the boot is Accepted", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootWith(csms, "Pending", 3600);
    try {
      csms.send([
        2,
        "t-1",
        "TriggerMessage",
        { requestedMessage: "BootNotification" },
      ]);
      const boot = await csms.waitForFrame(
        (f) =>
          f[0] === 2 && f[2] === "BootNotification" && f !== csms.received[0],
      );
      csms.replyCallResult(String(boot[1]), {
        status: "Accepted",
        currentTime: "2026-12-24T00:00:00.000Z",
        interval: 3600,
      });
      await csms.waitForCall("StatusNotification");
      cp.sendHeartbeat();
      await csms.waitForCall("Heartbeat");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B02.FR.03: TransactionEvents held back by a Pending boot are queued and sent after the Accepted one", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootedV201ChargePoint(csms, "CP-BOOT-GATE-TX");
    const reboot = async (status: "Pending" | "Accepted") => {
      const seen = csms.received.length;
      cp.boot();
      const boot = await csms.waitForFrame(
        (f) =>
          f[0] === 2 &&
          f[2] === "BootNotification" &&
          csms.received.indexOf(f) >= seen,
      );
      csms.replyCallResult(String(boot[1]), {
        status,
        currentTime: "2026-12-24T00:00:00.000Z",
        interval: 3600,
      });
      await sleep(50);
    };
    const ended = (f: OcppFrame) =>
      f[0] === 2 &&
      f[2] === "TransactionEvent" &&
      (f[3] as { eventType?: string }).eventType === "Ended";
    try {
      cp.startTransaction("TAG-GATE", 1);
      await csms.waitForFrame(
        (f) =>
          f[0] === 2 &&
          f[2] === "TransactionEvent" &&
          (f[3] as { eventType?: string }).eventType === "Started",
      );
      await reboot("Pending");
      cp.stopTransaction(1);
      await sleep(200);
      expect(csms.received.some(ended)).toBe(false);
      await reboot("Accepted");
      const frame = await csms.waitForFrame(ended);
      expect(frame[3]).toMatchObject({ eventType: "Ended", offline: true });
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
