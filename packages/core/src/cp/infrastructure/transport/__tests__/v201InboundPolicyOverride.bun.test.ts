import { describe, it, expect } from "bun:test";
import { answerTo, bootedV201ChargePoint, startMockCsms } from "./mockCsms";

/**
 * #349: on OCPP 2.0.1 the inbound CALL dispatch now consults what the 1.6
 * handler always did — the csmsCallTrigger event, inbound policies and
 * one-shot response overrides — and a scenario may spell the action in
 * either version's vocabulary.
 */
const REQUEST_START = {
  idToken: { idToken: "REMOTE-TAG", type: "ISO14443" },
  remoteStartId: 1,
  evseId: 1,
};

describe("OCPP 2.0.1 inbound policy / response override / csmsCallTrigger (#349)", () => {
  it("a responseOverride armed under the 1.6 name answers the 2.0.1 CALL once", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-OVERRIDE");
    try {
      cp.armResponseOverride("RemoteStartTransaction", "Rejected");
      csms.send([2, "rs-1", "RequestStartTransaction", REQUEST_START]);
      const first = await csms.waitForFrame(answerTo("rs-1"));
      expect(first[0]).toBe(3);
      expect(first[2]).toEqual({ status: "Rejected" });

      // One-shot: the next call reaches the real handler.
      csms.send([2, "rs-2", "RequestStartTransaction", REQUEST_START]);
      const second = await csms.waitForFrame(answerTo("rs-2"));
      expect(second[0]).toBe(3);
      expect((second[2] as { status: string }).status).toBe("Accepted");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("an inboundPolicy of kind callerror answers with the CALLERROR it names", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-POLICY-ERR");
    try {
      cp.setInboundCallPolicy("Reset", {
        kind: "callerror",
        errorCode: "NotSupported",
        errorDescription: "policy under test",
      });
      csms.send([2, "reset-1", "Reset", { type: "Immediate" }]);
      const answer = await csms.waitForFrame(answerTo("reset-1"));
      expect(answer[0]).toBe(4);
      expect(answer[2]).toBe("NotSupported");
      expect(answer[3]).toBe("policy under test");

      // Sticky: the second Reset gets the same refusal.
      csms.send([2, "reset-2", "Reset", { type: "Immediate" }]);
      expect((await csms.waitForFrame(answerTo("reset-2")))[0]).toBe(4);

      // Cleared: the handler answers again.
      cp.clearInboundCallPolicy("Reset");
      csms.send([2, "reset-3", "Reset", { type: "Immediate" }]);
      expect((await csms.waitForFrame(answerTo("reset-3")))[0]).toBe(3);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("a policy applies before the codec's verdict on a CALL whose payload is not an object", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-POLICY-SCALAR");
    try {
      // No policy: the SDK's ProtocolError is the answer.
      csms.send([2, "scalar-1", "Reset", 42]);
      const refused = await csms.waitForFrame(answerTo("scalar-1"));
      expect(refused[0]).toBe(4);
      expect(refused[2]).toBe("ProtocolError");

      cp.setInboundCallPolicy("Reset", { kind: "ignore" });
      csms.send([2, "scalar-2", "Reset", 42]);
      await expect(
        csms.waitForFrame(answerTo("scalar-2"), 300),
      ).rejects.toThrow();

      cp.setInboundCallPolicy("Reset", {
        kind: "callerror",
        errorCode: "NotSupported",
        errorDescription: "policy under test",
      });
      csms.send([2, "scalar-3", "Reset", "text"]);
      const chosen = await csms.waitForFrame(answerTo("scalar-3"));
      expect(chosen[0]).toBe(4);
      expect(chosen[2]).toBe("NotSupported");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("an inboundPolicy of kind ignore answers nothing", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-POLICY-IGNORE");
    try {
      cp.setInboundCallPolicy("RequestStopTransaction", { kind: "ignore" });
      csms.send([
        2,
        "stop-1",
        "RequestStopTransaction",
        { transactionId: "t" },
      ]);
      await expect(
        csms.waitForFrame(answerTo("stop-1"), 300),
      ).rejects.toThrow();
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("every incoming CALL is surfaced to the scenario layer under its wire name", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-TRIGGER");
    try {
      const seen: Array<{ action: string }> = [];
      cp.events.on("incomingCallReceived", (evt: { action: string }) =>
        seen.push(evt),
      );
      csms.send([2, "rs-1", "RequestStartTransaction", REQUEST_START]);
      await csms.waitForFrame(answerTo("rs-1"));
      expect(seen.map((e) => e.action)).toEqual(["RequestStartTransaction"]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("an override armed as ChangeConfiguration is not honoured for SetVariables — the handler answers", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-OVERRIDE-SETVARS");
    try {
      cp.armResponseOverride("ChangeConfiguration", "Rejected");
      csms.send([
        2,
        "sv-1",
        "SetVariables",
        {
          setVariableData: [
            {
              attributeValue: "60",
              component: { name: "OCPPCommCtrlr" },
              variable: { name: "HeartbeatInterval" },
            },
          ],
        },
      ]);
      const answer = await csms.waitForFrame(answerTo("sv-1"));
      expect(answer[0]).toBe(3);
      expect(answer[2]).not.toEqual({ status: "Rejected" });
      expect(
        (answer[2] as { setVariableResult?: unknown[] }).setVariableResult,
      ).toBeDefined();
      // Consumed all the same: it does not linger for a later call.
      expect(cp.hasResponseOverride("ChangeConfiguration")).toBe(false);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("an override armed under both spellings is consumed once, under both", async () => {
    const csms = startMockCsms();
    const cp = await bootedV201ChargePoint(csms, "CP201-OVERRIDE-BOTH");
    try {
      cp.armResponseOverride("RemoteStartTransaction", "Rejected");
      cp.armResponseOverride("RequestStartTransaction", "Rejected");
      csms.send([2, "rs-1", "RequestStartTransaction", REQUEST_START]);
      expect((await csms.waitForFrame(answerTo("rs-1")))[2]).toEqual({
        status: "Rejected",
      });
      expect(cp.hasResponseOverride("RemoteStartTransaction")).toBe(false);
      expect(cp.hasResponseOverride("RequestStartTransaction")).toBe(false);
      csms.send([2, "rs-2", "RequestStartTransaction", REQUEST_START]);
      expect(
        ((await csms.waitForFrame(answerTo("rs-2")))[2] as { status: string })
          .status,
      ).toBe("Accepted");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
