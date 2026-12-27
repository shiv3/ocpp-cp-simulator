import { afterEach, describe, expect, it } from "bun:test";

import type { BootOnReconnectMode } from "../../../domain/charge-point/bootOnReconnect";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { VirtualClock } from "../../../shared/clock";
import { startMockCsms, type MockCsms } from "./mockCsms";
import { answerEverythingElse, callsOf, stationFor } from "./stationHarness";

/**
 * OCPP-J 1.6 section 5.4: after an automatic reconnect the station sends no
 * BootNotification unless its content changed, or the last one was not
 * Accepted. `bootOnReconnect` picks the behaviour.
 */
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function accept(csms: MockCsms, status: "Accepted" | "Pending" = "Accepted") {
  const boots = callsOf(csms, "BootNotification");
  const last = boots[boots.length - 1];
  if (!last) throw new Error("no BootNotification");
  csms.replyCallResult(last[1] as string, {
    status,
    currentTime: "2026-12-27T00:00:00.000Z",
    interval: 300,
  });
}

async function started(
  csms: MockCsms,
  mode: BootOnReconnectMode | undefined,
  id = "CP-BOOT-16",
): Promise<ChargePoint> {
  const cp = stationFor(csms, id, "OCPP-1.6J", {
    bootOnReconnect: mode ?? "spec",
  });
  cleanups.push(() => cp.disconnect());
  cleanups.push(answerEverythingElse(csms, ["BootNotification"]));
  cp.connect();
  await csms.waitForCall("BootNotification");
  accept(csms);
  await csms.waitForFrame((f) => f[0] === 2 && f[2] === "StatusNotification");
  return cp;
}

async function reconnected(csms: MockCsms, opens: number): Promise<void> {
  const until = Date.now() + 15_000;
  while (csms.openCount() < opens) {
    if (Date.now() > until) throw new Error("no reconnect");
    await sleep(20);
  }
  await sleep(400);
}

const boots = (csms: MockCsms) => callsOf(csms, "BootNotification").length;

describe("OCPP 1.6J reconnect and BootNotification (section 5.4)", () => {
  it("a clean close from the CSMS: no boot, the heartbeat goes on", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    const cp = await started(csms, undefined);
    csms.closeCurrentConnection(1000);
    await reconnected(csms, 2);
    expect(boots(csms)).toBe(1);
    expect(cp.bootAccepted).toBe(true);
    expect(cp.isOnline()).toBe(true);
  }, 30_000);

  it("a CSMS restart (the server goes away and comes back): no boot", async () => {
    const first = startMockCsms();
    const port = Number(new URL(first.url).port);
    const cp = await started(first, undefined);
    await first.stop();
    const second = startMockCsms({ port });
    cleanups.push(() => second.stop());
    await reconnected(second, 1);
    expect(boots(first) + boots(second)).toBe(1);
    expect(cp.bootAccepted).toBe(true);
  }, 30_000);

  it("a last boot that was Pending boots again after the loss", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    const cp = stationFor(csms, "CP-PENDING", "OCPP-1.6J", {
      bootOnReconnect: "spec",
    });
    cleanups.push(() => cp.disconnect());
    cp.connect();
    await csms.waitForCall("BootNotification");
    accept(csms, "Pending");
    await sleep(200);
    csms.closeCurrentConnection(1006);
    await reconnected(csms, 2);
    expect(boots(csms)).toBe(2);
  }, 30_000);

  it("boot data changed while offline boots again", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    const cp = await started(csms, undefined);
    (cp as unknown as { _bootNotification: object })._bootNotification = {
      ...(cp as unknown as { _bootNotification: object })._bootNotification,
      firmwareVersion: "9.9",
    };
    csms.closeCurrentConnection(1006);
    await reconnected(csms, 2);
    expect(boots(csms)).toBe(2);
  }, 30_000);

  it("boots again when the wire identity changed while offline", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    const cp = await started(csms, undefined);
    (cp as unknown as { ocppIdentity: string }).ocppIdentity = "OTHER-IDENTITY";
    csms.closeCurrentConnection(1006);
    await reconnected(csms, 2);
    expect(boots(csms)).toBe(2);
  }, 30_000);

  it("always boots at every reconnect; never does not, even with changed data", async () => {
    for (const [mode, expected] of [
      ["always", 2],
      ["never", 1],
    ] as const) {
      const csms = startMockCsms();
      cleanups.push(() => csms.stop());
      const cp = await started(csms, mode, `CP-${mode}`);
      (cp as unknown as { _bootNotification: object })._bootNotification = {
        ...(cp as unknown as { _bootNotification: object })._bootNotification,
        firmwareVersion: "9.9",
      };
      csms.closeCurrentConnection(1006);
      await reconnected(csms, 2);
      expect(boots(csms)).toBe(expected);
    }
  }, 60_000);

  it("on the stepped clock the reconnect is the same: no boot, settled", async () => {
    const csms = startMockCsms();
    cleanups.push(() => csms.stop());
    const clock = new VirtualClock();
    const cp = stationFor(csms, "CP-STEP", "OCPP-1.6J", {
      clock,
      bootOnReconnect: "spec",
    });
    cleanups.push(() => cp.disconnect());
    cleanups.push(answerEverythingElse(csms, ["BootNotification"]));
    cp.connect();
    await csms.waitForCall("BootNotification");
    accept(csms);
    await csms.waitForFrame((f) => f[2] === "StatusNotification");
    csms.closeCurrentConnection(1006);
    await clock.advanceBy(60_000);
    await reconnected(csms, 2);
    expect(boots(csms)).toBe(1);
  }, 30_000);
});
