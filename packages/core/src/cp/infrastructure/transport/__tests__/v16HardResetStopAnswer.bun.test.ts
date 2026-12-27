import { describe, expect, it } from "bun:test";
import { VirtualClock } from "../../../shared/clock";
import { type OcppFrame, startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
} from "./stationHarness";

/**
 * #1692: a 1.6 Hard reset closes the connection, and a transaction message
 * that loses its answer that way is sent again after the boot (§3.7). So the
 * reset takes the answer to its StopTransaction.req first, for as long as the
 * CALL timeout; without one it goes on and the message stays queued (§5.14:
 * the Charge Point may send it after having restarted).
 */
async function hardResetWhileCharging(id: string) {
  const clock = new VirtualClock({ start: Date.UTC(2026, 0, 1) });
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, id, "OCPP-1.6J", { clock });
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const stopAnswering = answerEverythingElse(csms, [
    "StartTransaction",
    "StopTransaction",
  ]);
  const nth = (action: string, n: number): Promise<OcppFrame> =>
    csms.waitForFrame(
      (f) => callOf(action)(f) && callsOf(csms, action).indexOf(f) === n - 1,
    );
  const accept = (frame: OcppFrame, extra = {}) =>
    csms.replyCallResult(frame[1] as string, {
      idTagInfo: { status: "Accepted" },
      ...extra,
    });
  void cp.startTransaction("TAG", 1);
  accept(await nth("StartTransaction", 1), { transactionId: 7 });
  await csms.waitForFrame(
    (f) =>
      callOf("StatusNotification")(f) &&
      (f[3] as { status: string }).status === "Charging",
  );
  await Bun.sleep(50);
  csms.send([2, "reset", "Reset", { type: "Hard" }]);
  const stop = await nth("StopTransaction", 1);
  // Long enough for a reset that does not wait to have booted.
  await Bun.sleep(100);
  return {
    cp,
    csms,
    clock,
    stop,
    nth,
    accept,
    boots: () => callsOf(csms, "BootNotification").length,
    stops: () => callsOf(csms, "StopTransaction").map((f) => f[3]),
    acceptBoot: async (n: number) =>
      csms.replyCallResult((await nth("BootNotification", n))[1] as string, {
        status: "Accepted",
        currentTime: "2026-01-01T00:00:00.000Z",
        interval: 300,
      }),
    end: async () => {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    },
  };
}

describe("OCPP 1.6 Hard reset and the answer to its StopTransaction (#1692)", () => {
  it("takes the answer before it closes: one StopTransaction in all", async () => {
    const s = await hardResetWhileCharging("CP16-1692-ANSWERED");
    try {
      expect(s.boots()).toBe(1);
      expect(s.csms.openCount()).toBe(1);
      s.accept(s.stop);
      await s.acceptBoot(2);
      await Bun.sleep(100);
      expect(s.csms.openCount()).toBe(2);
      expect(s.stops()).toHaveLength(1);
    } finally {
      await s.end();
    }
  });

  it("goes on at the CALL timeout: the message follows the boot", async () => {
    const s = await hardResetWhileCharging("CP16-1692-TIMEOUT");
    try {
      await s.clock.advanceBy(29_000);
      await Bun.sleep(100);
      expect(s.boots()).toBe(1);
      await s.clock.advanceBy(1_000);
      await s.acceptBoot(2);
      s.accept(await s.nth("StopTransaction", 2));
      await Bun.sleep(50);
      expect(s.stops()).toEqual([s.stop[3], s.stop[3]]);
    } finally {
      await s.end();
    }
  });

  it("restarts with the next connection when this one is lost meanwhile", async () => {
    const s = await hardResetWhileCharging("CP16-1692-LOST");
    try {
      s.csms.closeCurrentConnection(1011);
      await Bun.sleep(100);
      expect(s.cp.getConnector(1)?.transaction ?? null).toBeNull();
      await s.clock.advanceBy(60_000);
      await s.acceptBoot(2);
      s.accept(await s.nth("StopTransaction", 2));
      await Bun.sleep(50);
      expect(s.boots()).toBe(2);
      expect(s.stops()).toEqual([s.stop[3], s.stop[3]]);
    } finally {
      await s.end();
    }
  });

  it("does not restart a station that lost its power meanwhile (#798)", async () => {
    const s = await hardResetWhileCharging("CP16-1692-POWER");
    try {
      s.cp.powerLoss();
      await s.clock.advanceBy(60_000);
      await Bun.sleep(100);
      expect(s.csms.openCount()).toBe(1);
      expect(s.boots()).toBe(1);
    } finally {
      await s.end();
    }
  });
});
