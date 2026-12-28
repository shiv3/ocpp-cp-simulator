import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { VirtualClock } from "../../../shared/clock";
import { startMockCsms, type MockCsms } from "./mockCsms";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import { answerEverythingElse, stationFor } from "./stationHarness";

/**
 * Lot 5 of the migration to ocpp-ts: on 1.6 the ocpp-ts session correlates
 * every CALL of the station (`SESSION_ACTIONS_V16`), and the station's serial
 * queue still decides when each one goes (OCPP-J 1.6 §4.1.1, one CALL at a
 * time).
 * What changes owner is the answer and the timeout; what the CSMS sees must
 * not change.
 */

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const heartbeats = (csms: MockCsms) =>
  csms.received.filter((f) => f[0] === 2 && f[2] === "Heartbeat");

/** Every message id the session took, in order. */
let viaSession: string[] = [];

/** Each Heartbeat the CSMS saw went through the session. */
function expectSessionOwned(csms: MockCsms): void {
  const ids = heartbeats(csms).map((f) => f[1]);
  expect(ids.length).toBeGreaterThan(0);
  expect(viaSession).toEqual(expect.arrayContaining(ids));
}

async function booted(clock?: VirtualClock): Promise<{
  csms: MockCsms;
  cp: ChargePoint;
}> {
  viaSession = [];
  const csms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = stationFor(csms, "CP-HB-SESSION", "OCPP-1.6J", {
    ...(clock && { clock }),
  });
  cleanups.push(() => cp.disconnect());
  const socket = (cp as unknown as { _webSocket: OCPPWebSocket })._webSocket;
  const original = socket.callThroughSession.bind(socket);
  socket.callThroughSession = (messageId, ...rest) => {
    const taken = original(messageId, ...rest);
    if (taken) viaSession.push(messageId);
    return taken;
  };
  // Every CALL but Heartbeat is answered: each row answers those itself.
  cleanups.push(
    answerEverythingElse(csms, [
      "BootNotification",
      "Heartbeat",
      "Authorize",
      "StartTransaction",
      "DataTransfer",
    ]),
  );
  cp.connect();
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-09-17T00:00:00.000Z",
    interval: 3600,
  });
  await csms.waitForFrame((f) => f[0] === 2 && f[2] === "StatusNotification");
  await Bun.sleep(100);
  return { csms, cp };
}

const settle = () => Bun.sleep(150);

describe("1.6 CALLs through the ocpp-ts session", () => {
  it("the boot's BootNotification and StatusNotifications go through the session, and are answered", async () => {
    const { csms, cp } = await booted();
    const boots = csms.received.filter(
      (f) => f[0] === 2 && f[2] === "BootNotification",
    );
    expect(boots).toHaveLength(1);
    expect(viaSession).toContain(boots[0][1] as string);
    const statuses = csms.received.filter(
      (f) => f[0] === 2 && f[2] === "StatusNotification",
    );
    expect(statuses.length).toBeGreaterThan(0);
    expect(viaSession).toEqual(
      expect.arrayContaining(statuses.map((f) => f[1])),
    );
    // Answered: the serial queue moved on, so a Heartbeat goes out at once.
    cp.sendHeartbeat();
    await settle();
    expect(heartbeats(csms)).toHaveLength(1);
  }, 20_000);

  it("Authorize: the answer goes through the session to the station", async () => {
    const { csms, cp } = await booted();
    const accepted = cp.authorizeAndWait("TAG-OK");
    const first = await csms.waitForCall("Authorize");
    csms.replyCallResult(first.messageId, {
      idTagInfo: { status: "Accepted" },
    });
    expect(await accepted).toBe("Accepted");
    // #181: a CALLERROR answering Authorize.req is a definite Invalid.
    const refused = cp.authorizeAndWait("TAG-ERR");
    const second = await csms.waitForFrame(
      (f) => f[0] === 2 && f[2] === "Authorize" && f[1] !== first.messageId,
    );
    csms.send([4, second[1] as string, "InternalError", "boom", {}]);
    expect(await refused).toBe("Invalid");
    expect(viaSession).toEqual(
      expect.arrayContaining([first.messageId, second[1]]),
    );
  }, 20_000);

  it("the transaction messages go through the session", async () => {
    const { csms, cp } = await booted();
    void cp.startTransaction("TAG-TX", 1);
    // A local start authorizes the tag first.
    const authorize = await csms.waitForCall("Authorize");
    csms.replyCallResult(authorize.messageId, {
      idTagInfo: { status: "Accepted" },
    });
    const start = await csms.waitForCall("StartTransaction");
    csms.replyCallResult(start.messageId, {
      idTagInfo: { status: "Accepted" },
      transactionId: 7,
    });
    await settle();
    cp.stopTransaction(1, "Local");
    await csms.waitForCall("StopTransaction");
    for (const action of ["StartTransaction", "StopTransaction"]) {
      const ids = csms.received
        .filter((f) => f[0] === 2 && f[2] === action)
        .map((f) => f[1]);
      expect(ids.length).toBeGreaterThan(0);
      expect(viaSession).toEqual(expect.arrayContaining(ids));
    }
  }, 20_000);

  it("DataTransfer and the security extension go through the session", async () => {
    const { csms, cp } = await booted();
    const answer = cp.sendDataTransfer("vendor", "probe", "x");
    const transfer = await csms.waitForCall("DataTransfer");
    csms.replyCallResult(transfer.messageId, { status: "Rejected" });
    expect((await answer).status).toBe("Rejected");
    void cp.sendSecurityEventNotification("FirmwareUpdated");
    const event = await csms.waitForCall("SecurityEventNotification");
    expect(viaSession).toEqual(
      expect.arrayContaining([transfer.messageId, event.messageId]),
    );
  }, 20_000);

  it("one Heartbeat in flight: the next goes once the CSMS answered", async () => {
    const { csms, cp } = await booted();
    cp.sendHeartbeat();
    cp.sendHeartbeat();
    await settle();
    expect(heartbeats(csms)).toHaveLength(1);
    csms.replyCallResult(heartbeats(csms)[0][1] as string, {
      currentTime: "2026-09-17T00:01:00.000Z",
    });
    await settle();
    expect(heartbeats(csms)).toHaveLength(2);
    expectSessionOwned(csms);
  }, 20_000);

  it("a CALLERROR answers it too", async () => {
    const { csms, cp } = await booted();
    cp.sendHeartbeat();
    cp.sendHeartbeat();
    await settle();
    csms.send([
      4,
      heartbeats(csms)[0][1] as string,
      "InternalError",
      "boom",
      {},
    ]);
    await settle();
    expect(heartbeats(csms)).toHaveLength(2);
    expectSessionOwned(csms);
  }, 20_000);

  it("an answer the SDK refuses is still the station's answer", async () => {
    const { csms, cp } = await booted();
    cp.sendHeartbeat();
    cp.sendHeartbeat();
    await settle();
    // Heartbeat.conf requires currentTime: the session reports it invalid,
    // and the station handles it as before.
    csms.replyCallResult(heartbeats(csms)[0][1] as string, {});
    await settle();
    expect(heartbeats(csms)).toHaveLength(2);
    expectSessionOwned(csms);
  }, 20_000);

  it("unanswered, it times out at 30 s of the station's clock, not before", async () => {
    const clock = new VirtualClock();
    const { csms, cp } = await booted(clock);
    cp.sendHeartbeat();
    cp.sendHeartbeat();
    await settle();
    expect(heartbeats(csms)).toHaveLength(1);
    await clock.advanceBy(29_000);
    await settle();
    expect(heartbeats(csms)).toHaveLength(1);
    await clock.advanceBy(1_000);
    await settle();
    expect(heartbeats(csms)).toHaveLength(2);
    expectSessionOwned(csms);
  }, 20_000);
});
