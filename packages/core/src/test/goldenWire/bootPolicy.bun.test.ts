// Runs under `bun test`: a real station with a fake CSMS on a real socket.
import { afterEach, describe, expect, it } from "bun:test";

import type { BootPolicy } from "../../cp/domain/charge-point/bootPolicy";
import { Rig } from "./rig";

/**
 * `chargerCapabilities.boot`: when the BootNotification of a socket open is
 * sent, and what still sends it.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A station that is not connected yet; the case connects it. */
const station = (
  boot: BootPolicy,
  version: "1.6" | "2.0.1" = "1.6",
): Promise<Rig> =>
  Rig.create({
    version,
    noConnect: true,
    transportOptions: { chargerCapabilities: { connectors: [], boot } },
  }).then((rig) => {
    rigs.push(rig);
    return rig;
  });

const boots = (rig: Rig) =>
  rig.frames.filter((f) => f.dir === "CP>" && f.action === "BootNotification");

describe.each(["1.6", "2.0.1"] as const)("OCPP %s", (version) => {
  it("untilTrigger: no BootNotification until the CSMS triggers it", async () => {
    const rig = await station({ mode: "untilTrigger" }, version);
    rig.cp.connect();
    await rig.csms.waitForConnection();
    await sleep(1_200);
    expect(boots(rig)).toHaveLength(0);
    const answer = await rig.csms.call("TriggerMessage", {
      requestedMessage: "BootNotification",
    });
    expect((answer.payload as { status: string }).status).toBe("Accepted");
    await rig.csms.waitForCall("BootNotification");
    expect(boots(rig)).toHaveLength(1);
  });

  it("untilTrigger holds on every new connection", async () => {
    const rig = await station({ mode: "untilTrigger" }, version);
    rig.cp.connect();
    await rig.csms.waitForConnection();
    rig.csms.dropConnection();
    await sleep(300);
    while (rig.csms.openCount < 2) await sleep(100);
    await sleep(1_000);
    expect(boots(rig)).toHaveLength(0);
  }, 20_000);

  it("delayMs: the BootNotification follows the open after the delay", async () => {
    const rig = await station({ delayMs: 800 }, version);
    rig.cp.connect();
    await rig.csms.waitForConnection();
    const opened = Date.now();
    await sleep(400);
    expect(boots(rig)).toHaveLength(0);
    await rig.csms.waitForCall("BootNotification");
    expect(Date.now() - opened).toBeGreaterThanOrEqual(700);
  });

  it("a boot the CSMS triggers during the delay replaces the delayed one", async () => {
    const rig = await station({ delayMs: 1_500 }, version);
    rig.cp.connect();
    await rig.csms.waitForConnection();
    await sleep(300);
    await rig.csms.call("TriggerMessage", {
      requestedMessage: "BootNotification",
    });
    await rig.csms.waitForCall("BootNotification");
    await sleep(2_000);
    expect(boots(rig)).toHaveLength(1);
  }, 20_000);

  it("a local reset during the delay replaces the delayed boot", async () => {
    const rig = await station({ delayMs: 1_500 }, version);
    rig.cp.connect();
    await rig.csms.waitForConnection();
    await sleep(300);
    rig.cp.reset("LocalReset");
    await rig.csms.waitForCall("BootNotification", { timeoutMs: 20_000 });
    await sleep(2_500);
    expect(boots(rig)).toHaveLength(1);
  }, 30_000);

  it("a drop during the delay: the next open boots again, after the delay", async () => {
    const rig = await station({ delayMs: 1_500 }, version);
    rig.cp.connect();
    await rig.csms.waitForConnection();
    await sleep(300);
    rig.csms.dropConnection();
    while (rig.csms.openCount < 2) await sleep(100);
    const reopened = Date.now();
    expect(boots(rig)).toHaveLength(0);
    await rig.csms.waitForCall("BootNotification", { timeoutMs: 20_000 });
    expect(Date.now() - reopened).toBeGreaterThanOrEqual(1_300);
    expect(boots(rig)).toHaveLength(1);
  }, 40_000);

  it("the standard block values boot at once", async () => {
    const rig = await station({ mode: "normal", delayMs: 0 }, version);
    rig.cp.connect();
    await rig.csms.waitForCall("BootNotification");
  });
});

it("a Reset still boots at once under untilTrigger", async () => {
  const rig = await station({ mode: "untilTrigger" });
  rig.cp.connect();
  await rig.csms.waitForConnection();
  await rig.csms.call("Reset", { type: "Soft" });
  await rig.csms.waitForCall("BootNotification", { timeoutMs: 20_000 });
}, 30_000);
