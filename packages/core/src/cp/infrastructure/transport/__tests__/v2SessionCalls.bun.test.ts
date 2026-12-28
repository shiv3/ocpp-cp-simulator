import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { VirtualClock } from "../../../shared/clock";
import { startMockCsms, type MockCsms } from "./mockCsms";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import { answerEverythingElse, stationFor } from "./stationHarness";

/**
 * Lot 6 of the migration to ocpp-ts: on 2.0.1 and 2.1 the ocpp-ts session
 * correlates every CALL of the station but TransactionEvent
 * (`SESSION_ACTIONS_V2`), and the station's call pipeline still decides when
 * each one goes (OCPP-J Part 4 §4.1.1, one CALL at a time). The session times
 * a CALL out after `MessageTimeout` of the station's clock.
 */
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const settle = () => new Promise((r) => setTimeout(r, 50));
const heartbeats = (csms: MockCsms) =>
  csms.received.filter((f) => f[0] === 2 && f[2] === "Heartbeat");

let viaSession: string[] = [];

async function booted(
  version: string,
  clock?: VirtualClock,
): Promise<{ csms: MockCsms; cp: ChargePoint }> {
  viaSession = [];
  const csms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = stationFor(csms, "CP-V2-SESSION", version, {
    ...(clock && { clock }),
  });
  cleanups.push(() => cp.disconnect());
  cp.events.on("error", () => undefined);
  const socket = (cp as unknown as { _webSocket: OCPPWebSocket })._webSocket;
  const original = socket.callThroughSession.bind(socket);
  socket.callThroughSession = (messageId, ...rest) => {
    const taken = original(messageId, ...rest);
    if (taken) viaSession.push(messageId);
    return taken;
  };
  cleanups.push(answerEverythingElse(csms, ["BootNotification", "Heartbeat"]));
  cp.connect();
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2030-01-01T00:00:00.000Z",
    interval: 3600,
  });
  await csms.waitForFrame(
    (frame) => frame[0] === 2 && frame[2] === "StatusNotification",
  );
  await settle();
  return { csms, cp };
}

describe.each(["OCPP-2.0.1", "OCPP-2.1"])(
  "%s CALLs through the ocpp-ts session",
  (version) => {
    it("the boot and the StatusNotifications go through the session", async () => {
      const { csms } = await booted(version);
      const ids = csms.received
        .filter(
          (f) =>
            f[0] === 2 &&
            (f[2] === "BootNotification" || f[2] === "StatusNotification"),
        )
        .map((f) => f[1]);
      expect(ids.length).toBeGreaterThan(1);
      expect(viaSession).toEqual(expect.arrayContaining(ids));
    }, 20_000);

    it("a Heartbeat answered through the session frees the slot", async () => {
      const { csms, cp } = await booted(version);
      cp.sendHeartbeat();
      cp.sendHeartbeat();
      await settle();
      expect(heartbeats(csms)).toHaveLength(1);
      csms.replyCallResult(heartbeats(csms)[0]![1] as string, {
        currentTime: "2030-01-01T00:00:00.000Z",
      });
      await settle();
      expect(heartbeats(csms)).toHaveLength(2);
      expect(viaSession).toEqual(
        expect.arrayContaining(heartbeats(csms).map((f) => f[1])),
      );
    }, 20_000);

    it("unanswered, it times out at MessageTimeout of the station's clock, not before", async () => {
      const clock = new VirtualClock();
      const { csms, cp } = await booted(version, clock);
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
      expect(viaSession).toEqual(
        expect.arrayContaining(heartbeats(csms).map((f) => f[1])),
      );
    }, 20_000);
  },
);
