import { describe, it, expect } from "bun:test";
import { answerTo, startMockCsms } from "./mockCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("OCPP 1.6 boot gate (§4.2 Pending)", () => {
  it("sends the SignCertificate an ExtendedTriggerMessage asks for while Pending", async () => {
    // The key pair takes a moment: the CALL leaves after an await.
    const csms = startMockCsms({ answerCalls: true });
    const cp = createChargePoint(
      "CP-SIGN-PENDING",
      DefaultBootNotification,
      1,
      csms.url,
      null,
      null,
      null,
      {},
      [],
      "OCPP-1.6J",
      {},
    );
    cp.events.on("error", () => undefined);
    const actions = (): string[] =>
      csms.received.filter((f) => f[0] === 2).map((f) => String(f[2]));
    try {
      cp.connect();
      const boot = await csms.waitForCall("BootNotification");
      csms.replyCallResult(boot.messageId, {
        status: "Pending",
        currentTime: "2026-12-24T00:00:00.000Z",
        interval: 3600,
      });
      await sleep(50);
      csms.send([
        2,
        "t-1",
        "ExtendedTriggerMessage",
        { requestedMessage: "SignChargePointCertificate" },
      ]);
      const answer = await csms.waitForFrame(answerTo("t-1"));
      expect(answer[2]).toEqual({ status: "Accepted" });
      await csms.waitForCall("SignCertificate");
      // One the station sends by itself stays blocked.
      await cp.sendSignCertificate();
      await sleep(100);
      expect(actions()).toEqual(["BootNotification", "SignCertificate"]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
