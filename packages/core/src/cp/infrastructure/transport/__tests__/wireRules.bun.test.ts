import { afterEach, describe, expect, it } from "bun:test";

import type { WireFault } from "../../../domain/charge-point/wireFaults";
import { startMockCsms, type MockCsms } from "./mockCsms";
import { answerEverythingElse, bootedChargePoint } from "./stationHarness";

/**
 * `chargerCapabilities.faults` frame rules on the wire of a 1.6J station:
 * rewrite, lose, delay, duplicate, sendBefore and sendAfter. The station's own
 * state machine is not told: it believes it sent the original frame.
 */
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function station(faults: WireFault[]) {
  const csms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = await bootedChargePoint(csms, "CP-WIRE-RULES", "OCPP-1.6J", {
    chargerCapabilities: { connectors: [], faults },
  });
  cleanups.push(() => cp.disconnect());
  cleanups.push(answerEverythingElse(csms, ["BootNotification"]));
  // A boot after a reconnect (whatever the station's policy) is accepted.
  const answered = new Set<string>();
  const accepting = setInterval(() => {
    for (const f of csms.received) {
      const id = f[1] as string;
      if (f[0] !== 2 || f[2] !== "BootNotification" || answered.has(id))
        continue;
      answered.add(id);
      csms.replyCallResult(id, {
        status: "Accepted",
        currentTime: "2026-12-27T00:00:00.000Z",
        interval: 300,
      });
    }
  }, 5);
  cleanups.push(() => clearInterval(accepting));
  return { csms, cp };
}

/** Frames the CSMS got after the boot, request frames only, as action+payload. */
const calls = (csms: MockCsms) =>
  csms.received
    .filter((f) => f[0] === 2 && f[2] !== "BootNotification")
    .filter((f) => f[2] !== "StatusNotification")
    .map((f) => [f[2], f[3]]);

describe("wire rules on a 1.6J station", () => {
  it("rewrite sets and removes payload fields by path", async () => {
    const { csms, cp } = await station([
      {
        when: { on: "sent:Heartbeat" },
        do: "rewrite",
        set: { "a.b[1]": 5, x: "y" },
        remove: ["x"],
      },
    ]);
    cp.sendHeartbeat();
    await sleep(200);
    expect(calls(csms)).toEqual([["Heartbeat", { a: { b: [null, 5] } }]]);
  }, 20_000);

  it("lose: the frame never arrives", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "lose" },
    ]);
    cp.sendHeartbeat();
    await sleep(300);
    expect(calls(csms)).toEqual([]);
  }, 20_000);

  it("duplicate sends the frame again, same id", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "duplicate", copies: 2 },
    ]);
    cp.sendHeartbeat();
    await sleep(300);
    const beats = csms.received.filter((f) => f[2] === "Heartbeat");
    expect(beats).toHaveLength(3);
    expect(new Set(beats.map((f) => f[1])).size).toBe(1);
  }, 20_000);

  it("delay holds the frame for forMs", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "delay", forMs: 400 },
    ]);
    cp.sendHeartbeat();
    await sleep(150);
    expect(calls(csms)).toEqual([]);
    await sleep(600);
    expect(calls(csms).map((c) => c[0])).toEqual(["Heartbeat"]);
  }, 20_000);

  it("sendBefore and sendAfter bracket the frame", async () => {
    const { csms, cp } = await station([
      {
        when: { on: "sent:Heartbeat" },
        do: "sendBefore",
        frame: '[2,"pre-1","DataTransfer",{"vendorId":"v","messageId":"a"}]',
      },
      {
        when: { on: "sent:Heartbeat" },
        do: "sendAfter",
        frame: [2, "post-1", "DataTransfer", { vendorId: "v", messageId: "b" }],
      },
    ]);
    cp.sendHeartbeat();
    await sleep(300);
    expect(calls(csms).map((c) => c[0])).toEqual([
      "DataTransfer",
      "Heartbeat",
      "DataTransfer",
    ]);
  }, 20_000);

  it("silence wins over frames a rule writes (duplicate, sendAfter)", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "duplicate", copies: 2 },
      {
        when: { on: "sent:Heartbeat" },
        do: "sendAfter",
        frame: [2, "post-1", "DataTransfer", { vendorId: "v" }],
      },
      { when: { on: "sent:Heartbeat" }, do: "silence", forMs: 2000 },
    ]);
    cp.sendHeartbeat();
    await sleep(400);
    expect(calls(csms).map((c) => c[0])).toEqual(["Heartbeat"]);
  }, 20_000);

  it("a delayed frame is lost with the connection it was due on", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "delay", forMs: 600 },
    ]);
    cp.sendHeartbeat();
    await sleep(100);
    const opens = csms.openCount();
    csms.closeCurrentConnection(1006);
    const until = Date.now() + 10_000;
    while (csms.openCount() <= opens && Date.now() < until) await sleep(20);
    await sleep(900);
    expect(calls(csms).filter((c) => c[0] === "Heartbeat")).toEqual([]);
  }, 30_000);

  it("a frame a rule could not write leaves nothing behind: the same frame later is still ruled", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "delay", forMs: 300, every: true },
    ]);
    cp.sendHeartbeat();
    await sleep(50);
    const opens = csms.openCount();
    csms.closeCurrentConnection(1006);
    const until = Date.now() + 10_000;
    while (csms.openCount() <= opens && Date.now() < until) await sleep(20);
    await sleep(500);
    const before = calls(csms).length;
    cp.sendHeartbeat();
    await sleep(100);
    expect(calls(csms).length).toBe(before);
    await sleep(500);
    expect(calls(csms).length).toBe(before + 1);
  }, 30_000);

  it("a rule with nth fires once, on that match; a lost CALL holds the serial queue", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat", nth: 2 }, do: "lose" },
    ]);
    cp.sendHeartbeat();
    await sleep(100);
    cp.sendHeartbeat();
    await sleep(100);
    cp.sendHeartbeat();
    await sleep(200);
    // The second is lost and unanswered: 1.6 sends one CALL at a time, so the
    // third waits behind it (until the call timeout), as on a real station.
    expect(calls(csms).map((c) => c[0])).toEqual(["Heartbeat"]);
  }, 20_000);

  it("suppress: the CALL is never sent, the station goes on as if answered", async () => {
    const { csms, cp } = await station([
      {
        when: { on: "sent:Heartbeat" },
        do: "suppress",
        answer: { currentTime: "2026-12-27T00:00:00.000Z" },
      },
    ]);
    cp.sendHeartbeat();
    cp.sendHeartbeat();
    await sleep(400);
    // The first never left; the second went out at once (no wait for the 30 s
    // call timeout of an unanswered CALL).
    expect(calls(csms).map((c) => c[0])).toEqual(["Heartbeat"]);
  }, 20_000);

  it("hold keeps the frame until release; a timed hold lets go by itself", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "hold", id: "h1" },
    ]);
    cp.sendHeartbeat();
    await sleep(300);
    expect(calls(csms)).toEqual([]);
    expect(cp.wireRules.release("other")).toBe(0);
    expect(cp.wireRules.release("h1")).toBe(1);
    await sleep(200);
    expect(calls(csms).map((c) => c[0])).toEqual(["Heartbeat"]);
  }, 20_000);

  it("reorder sends the frame behind the next one", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "reorder" },
    ]);
    cp.sendHeartbeat();
    await sleep(100);
    void cp.sendRawFrame({
      frame: '[2,"raw-1","DataTransfer",{"vendorId":"v"}]',
      waitMs: 0,
    });
    await sleep(300);
    expect(calls(csms).map((c) => c[0])).toEqual(["DataTransfer", "Heartbeat"]);
  }, 20_000);

  it("consecutive reordered frames keep their order and go out behind the next frame that is not reordered", async () => {
    const { csms, cp } = await station([
      { when: { on: "sent:Heartbeat" }, do: "reorder" },
      { when: { on: "sent:DataTransfer" }, do: "reorder" },
    ]);
    cp.sendHeartbeat();
    await sleep(100);
    void cp.sendRawFrame({
      frame: '[2,"raw-1","DataTransfer",{"vendorId":"v"}]',
      waitMs: 0,
    });
    await sleep(100);
    expect(calls(csms)).toEqual([]);
    void cp.sendRawFrame({
      frame: '[2,"raw-2","Authorize",{"idTag":"T"}]',
      waitMs: 0,
    });
    await sleep(300);
    expect(calls(csms).map((c) => c[0])).toEqual([
      "Authorize",
      "Heartbeat",
      "DataTransfer",
    ]);
  }, 20_000);

  it("arming refuses a list that takes the rules in force past the limit, and adds nothing", async () => {
    const { cp } = await station([]);
    const rule = (id: string): WireFault => ({
      when: { on: "sent:Heartbeat" },
      do: "rewrite",
      set: { a: 1 },
      id,
    });
    cp.wireRules.arm(
      "scn",
      Array.from({ length: 60 }, (_, i) => rule(`r${i}`)),
    );
    expect(() =>
      cp.wireRules.arm(
        "scn",
        Array.from({ length: 41 }, (_, i) => rule(`s${i}`)),
      ),
    ).toThrow(/disarm first/);
    expect(cp.wireRules.armedCount).toBe(60);
    cp.wireRules.arm(
      "scn",
      Array.from({ length: 40 }, (_, i) => rule(`t${i}`)),
    );
    expect(cp.wireRules.armedCount).toBe(100);
    cp.wireRules.disarm("scn");
    expect(cp.wireRules.armedCount).toBe(0);
  }, 20_000);

  it("a hold with forMs of 0 is refused", async () => {
    const { cp } = await station([]);
    expect(() =>
      cp.wireRules.arm("scn", [
        { when: { on: "sent:Heartbeat" }, do: "hold", forMs: 0 },
      ]),
    ).toThrow(/at least 1/);
  }, 20_000);

  it("rules armed at run time apply, and disarm puts everything back", async () => {
    const { csms, cp } = await station([]);
    expect(cp.wireRules.armedCount).toBe(0);
    cp.wireRules.arm("scn", [
      { when: { on: "sent:Heartbeat" }, do: "hold", id: "r" },
    ]);
    expect(cp.wireRules.armedCount).toBe(1);
    cp.sendHeartbeat();
    await sleep(200);
    expect(calls(csms)).toEqual([]);
    // Disarming lets the held frame go out and takes the rule away.
    expect(cp.wireRules.disarm("scn")).toBe(1);
    await sleep(200);
    expect(calls(csms).map((c) => c[0])).toEqual(["Heartbeat"]);
    expect(cp.wireRules.armedCount).toBe(0);
    expect(cp.wireRules.disarm("scn")).toBe(0);
  }, 20_000);

  it("a malformed rule is refused when armed, and the station keeps its rules", async () => {
    const { cp } = await station([]);
    expect(() =>
      cp.wireRules.arm("scn", [
        { when: { on: "sent:Heartbeat" }, do: "suppress" },
      ]),
    ).toThrow(/answer/);
    expect(cp.wireRules.armedCount).toBe(0);
  }, 20_000);

  it("set reads values from the station: time with an offset and a connector's state", async () => {
    const { csms, cp } = await station([
      {
        when: { on: "sent:Heartbeat" },
        do: "rewrite",
        set: {
          at: {
            $from: "station.now",
            offsetSeconds: -60,
            format: "noFraction",
            utcOffset: "+09:00",
          },
          status: { $from: "station.connector.1.status" },
          tag: { $from: "station.connector.1.idTag" },
          none: { $from: "station.connector.7.transactionId" },
        },
      },
    ]);
    cp.sendHeartbeat();
    await sleep(200);
    const [, payload] = calls(csms)[0] as [string, Record<string, unknown>];
    expect(payload.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/);
    expect(payload.status).toBe("Available");
    expect(payload.tag).toBeNull();
    expect(payload.none).toBeNull();
  }, 20_000);
});
