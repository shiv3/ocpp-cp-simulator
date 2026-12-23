import { describe, expect, it } from "bun:test";
import { startMockCsms } from "./mockCsms";
import { answerEverythingElse, bootedChargePoint } from "./stationHarness";

/**
 * CODE-E01: the "one transaction per connector" check ran only before the
 * Authorize wait. Two local starts on one connector that overlap in that wait
 * (a double API call, a scenario start next to an operator start), or a
 * remote start that begins while a local start waits, both passed it, and the
 * second replaced the first transaction in the engine while its
 * StartTransaction.req was already on the wire. The checks now run again once
 * the wait is over.
 */
describe("OCPP 1.6 starts that overlap in the Authorize wait (CODE-E01)", () => {
  it("starts one transaction for two local starts that wake together", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-E01-A", "OCPP-1.6J");
    const stopAnswering = answerEverythingElse(csms, ["Authorize"]);
    try {
      const first = cp.startTransaction("TAG-E01", 1);
      const second = cp.startTransaction("TAG-E01", 1);
      // Each start sends its Authorize.req; the first answer wakes both.
      const auth = await csms.waitForCall("Authorize");
      csms.replyCallResult(auth.messageId, {
        idTagInfo: { status: "Accepted" },
      });
      const auth2 = await csms.waitForFrame(
        (f) => f[0] === 2 && f[2] === "Authorize" && f[1] !== auth.messageId,
      );
      csms.replyCallResult(auth2[1] as string, {
        idTagInfo: { status: "Accepted" },
      });
      const outcomes = await Promise.all([first, second]);
      expect(outcomes.filter((o) => o.started).length).toBe(1);
      const starts = () =>
        csms.received.filter((f) => f[0] === 2 && f[2] === "StartTransaction");
      for (let i = 0; i < 100 && starts().length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(starts().length).toBe(1);
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });

  it("does not start on a connector made Inoperative during the wait", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-E01-B", "OCPP-1.6J");
    const stopAnswering = answerEverythingElse(csms, ["Authorize"]);
    try {
      const start = cp.startTransaction("TAG-E01", 1);
      const auth = await csms.waitForCall("Authorize");
      cp.getConnector(1)!.availability = "Inoperative";
      csms.replyCallResult(auth.messageId, {
        idTagInfo: { status: "Accepted" },
      });
      expect((await start).started).toBe(false);
      expect(cp.getConnector(1)!.transaction).toBeNull();
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });
});
