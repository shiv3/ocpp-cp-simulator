import { describe, it, expect } from "bun:test";
import {
  startMockCsms,
  answerTo,
  bootedV201ChargePoint,
  type MockCsms,
} from "./mockCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

// OCPP 2.0.1 Part 2 §2.1.5: HeartbeatInterval has minLimit > 0. B01.FR.04:
// the BootNotification interval adjusts the heartbeat only when > 0.

async function setHeartbeatInterval(csms: MockCsms, id: string, value: string) {
  csms.send([
    2,
    id,
    "SetVariables",
    {
      setVariableData: [
        {
          attributeValue: value,
          component: { name: "OCPPCommCtrlr" },
          variable: { name: "HeartbeatInterval" },
        },
      ],
    },
  ]);
  const answer = await csms.waitForFrame(answerTo(id));
  return (
    answer[2] as {
      setVariableResult: Array<{
        attributeStatus: string;
        attributeStatusInfo?: { reasonCode: string };
      }>;
    }
  ).setVariableResult[0]!;
}

describe("OCPP 2.0.1 HeartbeatInterval", () => {
  it("rejects 0 and negative values with ValueOutOfRange (minLimit > 0)", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = await bootedV201ChargePoint(csms, "CP-HB-MIN");
    try {
      for (const [i, value] of ["0", "-5"].entries()) {
        const result = await setHeartbeatInterval(csms, `s-${i}`, value);
        expect(result.attributeStatus).toBe("Rejected");
        expect(result.attributeStatusInfo?.reasonCode).toBe("ValueOutOfRange");
      }
      expect(cp.configuration.getInteger("HeartbeatInterval")).toBe(300);
      const ok = await setHeartbeatInterval(csms, "s-ok", "1");
      expect(ok.attributeStatus).toBe("Accepted");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("B01.FR.04: a boot Accepted with interval 0 keeps the configured heartbeat", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = createChargePoint(
      "CP-HB-ZERO",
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
    cp.configuration.applyChange("HeartbeatInterval", "1");
    try {
      cp.connect();
      const boot = await csms.waitForCall("BootNotification");
      csms.replyCallResult(boot.messageId, {
        status: "Accepted",
        currentTime: "2026-12-24T00:00:00.000Z",
        interval: 0,
      });
      await csms.waitForCall("Heartbeat", 3000);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
