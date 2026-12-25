import { describe, it, expect } from "bun:test";
import { startMockCsms, type MockCsms } from "./mockCsms";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

// OCPP 2.0.1 Part 2 B02.FR.08: a BootNotification answered Pending with an
// interval > 0 is sent again once the interval has passed (B02.FR.04: not
// earlier).

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function station(csms: MockCsms): ChargePoint {
  const cp = createChargePoint(
    "CP-PENDING-RETRY",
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
  return cp;
}

const boots = (csms: MockCsms) =>
  csms.received.filter((f) => f[0] === 2 && f[2] === "BootNotification");

const answer = (
  csms: MockCsms,
  frame: unknown[],
  status: "Accepted" | "Pending",
  interval: number,
) =>
  csms.replyCallResult(String(frame[1]), {
    status,
    currentTime: "2026-12-24T00:00:00.000Z",
    interval,
  });

describe("OCPP 2.0.1 BootNotification retry after Pending (B02.FR.08)", () => {
  it("sends BootNotification again after the interval, not earlier", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = station(csms);
    try {
      cp.connect();
      await csms.waitForCall("BootNotification");
      answer(csms, boots(csms)[0]!, "Pending", 1);
      await sleep(700);
      expect(boots(csms)).toHaveLength(1);
      const second = await csms.waitForFrame(
        (f) =>
          f[0] === 2 && f[2] === "BootNotification" && f !== boots(csms)[0],
        2000,
      );
      expect(second[3]).toMatchObject({ reason: "PowerUp" });
      answer(csms, second, "Accepted", 3600);
      await csms.waitForCall("StatusNotification");
      // Accepted: no further retry.
      await sleep(1300);
      expect(boots(csms)).toHaveLength(2);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("drops the waiting retry when a triggered boot is Accepted first", async () => {
    const csms = startMockCsms({ answerCalls: true });
    const cp = station(csms);
    try {
      cp.connect();
      await csms.waitForCall("BootNotification");
      answer(csms, boots(csms)[0]!, "Pending", 1);
      await sleep(50);
      csms.send([
        2,
        "t-1",
        "TriggerMessage",
        { requestedMessage: "BootNotification" },
      ]);
      const triggered = await csms.waitForFrame(
        (f) =>
          f[0] === 2 && f[2] === "BootNotification" && f !== boots(csms)[0],
      );
      answer(csms, triggered, "Accepted", 3600);
      await sleep(1500);
      expect(boots(csms)).toHaveLength(2);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
