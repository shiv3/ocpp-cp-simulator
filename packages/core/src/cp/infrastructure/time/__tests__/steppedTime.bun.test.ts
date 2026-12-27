import { afterEach, describe, expect, it } from "bun:test";
import type { Server } from "bun";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createSteppedTime, type SteppedTime } from "../steppedTime";

const ORIGIN = Date.parse("2031-02-03T04:00:00Z");
const HOUR = 3_600_000;

type Frame = unknown[];

interface Csms {
  url: string;
  /** Every CALL a station sent, as `cpId|raw`, in arrival order. */
  calls: Array<{ path: string; frame: Frame }>;
  stop: () => void;
}

/** A CSMS that answers after `delayMs` of wall time (0: at once, null: never). */
function startCsms(
  delayMs: number | null,
  version: "1.6" | "2.0.1" = "1.6",
): Csms {
  const calls: Csms["calls"] = [];
  let txId = 0;
  const server: Server<{ path: string }> = Bun.serve<{ path: string }>({
    port: 0,
    fetch(req, srv) {
      const protocol = req.headers
        .get("sec-websocket-protocol")
        ?.split(",")[0]
        ?.trim();
      const path = new URL(req.url).pathname;
      if (
        srv.upgrade(req, {
          data: { path },
          headers: protocol ? { "sec-websocket-protocol": protocol } : {},
        })
      ) {
        return undefined;
      }
      return new Response("upgrade required", { status: 426 });
    },
    websocket: {
      message(ws, message) {
        const frame = JSON.parse(String(message)) as Frame;
        if (frame[0] !== 2) return;
        const path = ws.data.path;
        calls.push({ path, frame });
        const action = frame[2] as string;
        const reply = (): void => {
          const now = new Date(ORIGIN).toISOString();
          let payload: unknown = {};
          if (action === "BootNotification") {
            payload = { status: "Accepted", currentTime: now, interval: 300 };
          } else if (action === "Heartbeat") {
            payload = { currentTime: now };
          } else if (action === "Authorize") {
            payload = {
              idTagInfo: { status: "Accepted" },
              idTokenInfo: { status: "Accepted" },
            };
          } else if (action === "StartTransaction") {
            payload = {
              transactionId: ++txId,
              idTagInfo: { status: "Accepted" },
            };
          } else if (action === "StopTransaction") {
            payload = { idTagInfo: { status: "Accepted" } };
          }
          ws.send(JSON.stringify([3, frame[1], payload]));
        };
        if (delayMs === null) return;
        if (delayMs === 0) reply();
        else setTimeout(reply, delayMs);
      },
    },
  });
  void version;
  return {
    url: server.url.toString().replace(/^http/, "ws"),
    calls,
    stop: () => server.stop(true),
  };
}

let stop: Array<() => void> = [];
afterEach(() => {
  for (const f of stop) f();
  stop = [];
});

function station(
  time: SteppedTime,
  id: string,
  url: string,
  version = "OCPP-1.6J",
  ocppIdentity?: string,
): ChargePoint {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    1,
    url,
    null,
    { enabled: true, interval: 60, value: 1000 },
    null,
    {},
    [],
    version,
    ocppIdentity ? { ocppIdentity } : {},
    undefined,
    undefined,
    undefined,
    undefined,
    { clock: time.clockFor(id), seed: "t" },
  );
  cp.events.on("error", () => undefined);
  const off = time.attach(cp);
  stop.push(() => {
    off();
    cp.disconnect();
  });
  return cp;
}

const actions = (csms: Csms): string[] =>
  csms.calls.map((c) => c.frame[2] as string);

describe("stepped time over a real WebSocket", () => {
  it("settles a boot answered after a delay, without moving time", async () => {
    const csms = startCsms(30);
    stop.push(csms.stop);
    const time = createSteppedTime({ start: ORIGIN });
    const cp = station(time, "CP-A", csms.url);
    cp.connect();
    const r = await time.settle();
    expect(r.settled).toBe(true);
    expect(r.now).toBe(ORIGIN);
    expect(actions(csms)[0]).toBe("BootNotification");
    expect(r.sent).toBeGreaterThan(0);
    expect(r.nextDueAt).not.toBeNull();
  });

  it("runs a 1.6 charging session across hours, stamps the wire with simulated time, twice the same", async () => {
    const run = async (): Promise<string[]> => {
      const csms = startCsms(5);
      const time = createSteppedTime({ start: ORIGIN });
      const cp = station(time, "CP-S", csms.url);
      cp.connect();
      await time.settle();
      cp.startTransaction("TAG-1", 1);
      const r = await time.advance({ by: 3 * HOUR });
      expect(r.settled).toBe(true);
      expect(r.now).toBe(ORIGIN + 3 * HOUR);
      cp.stopTransaction(1);
      expect((await time.settle()).settled).toBe(true);
      const meters = csms.calls.filter((c) => c.frame[2] === "MeterValues");
      expect(meters.length).toBeGreaterThanOrEqual(179);
      const stamps = meters.map((m) =>
        Date.parse(
          (m.frame[3] as { meterValue: Array<{ timestamp: string }> })
            .meterValue[0].timestamp,
        ),
      );
      for (let i = 1; i < stamps.length; i++) {
        expect(stamps[i] - stamps[i - 1]).toBe(60_000);
      }
      expect(stamps[0]).toBeGreaterThan(ORIGIN);
      expect(stamps[stamps.length - 1]).toBeLessThanOrEqual(ORIGIN + 3 * HOUR);
      const start = csms.calls.find((c) => c.frame[2] === "StartTransaction")!;
      expect((start.frame[3] as { timestamp: string }).timestamp).toBe(
        new Date(ORIGIN).toISOString(),
      );
      const stopFrame = csms.calls.find(
        (c) => c.frame[2] === "StopTransaction",
      )!;
      expect((stopFrame.frame[3] as { timestamp: string }).timestamp).toBe(
        new Date(ORIGIN + 3 * HOUR).toISOString(),
      );
      expect(
        (stopFrame.frame[3] as { meterStop: number }).meterStop,
      ).toBeGreaterThan(0);
      const raw = csms.calls.map((c) => JSON.stringify(c.frame));
      csms.stop();
      return raw;
    };
    const first = await run();
    for (const off of stop.splice(0)) off();
    const second = await run();
    expect(second).toEqual(first);
  }, 30_000);

  it("runs a 2.0.1 session across hours", async () => {
    const csms = startCsms(5, "2.0.1");
    stop.push(csms.stop);
    const time = createSteppedTime({ start: ORIGIN });
    const cp = station(time, "CP-V", csms.url, "OCPP-2.0.1");
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    cp.connect();
    await time.settle();
    cp.evPlugIn(1);
    await time.settle();
    cp.startTransaction("TAG-2", 1);
    const r = await time.advance({ by: 2 * HOUR });
    expect(r.settled).toBe(true);
    cp.stopTransaction(1);
    await time.settle();
    const events = csms.calls.filter((c) => c.frame[2] === "TransactionEvent");
    const types = events.map(
      (c) => (c.frame[3] as { eventType: string }).eventType,
    );
    expect(types[0]).toBe("Started");
    expect(types[types.length - 1]).toBe("Ended");
    const ended = events[events.length - 1].frame[3] as { timestamp: string };
    expect(ended.timestamp).toBe(new Date(ORIGIN + 2 * HOUR).toISOString());
    expect(types.filter((t) => t === "Updated").length).toBeGreaterThan(0);
  }, 30_000);

  it("reports settled=false and names the call when the CSMS does not answer", async () => {
    const csms = startCsms(null);
    stop.push(csms.stop);
    const time = createSteppedTime({ start: ORIGIN });
    const cp = station(time, "CP-N", csms.url);
    cp.connect();
    const r = await time.advance({ by: HOUR }, { budgetMs: 300 });
    expect(r.settled).toBe(false);
    expect(r.now).toBeLessThan(ORIGIN + HOUR);
    expect(r.outstanding?.[0]).toMatchObject({
      cpId: "CP-N",
      action: "BootNotification",
    });
  });

  it("fires the timers of several stations in due order on one clock", async () => {
    const csms = startCsms(0);
    stop.push(csms.stop);
    const time = createSteppedTime({ start: ORIGIN });
    const ids = ["CP-3", "CP-1", "CP-2"];
    const cps = ids.map((id) => station(time, id, `${csms.url}${id}`));
    for (const cp of cps) cp.connect();
    await time.settle();
    const r = await time.advance({ by: 10 * 60_000 });
    expect(r.settled).toBe(true);
    const beats = csms.calls.filter((c) => c.frame[2] === "Heartbeat");
    expect(beats.length).toBe(6);
    // Same due instant: station id order (ties), then the next round.
    expect(beats.map((b) => b.path.split("/").pop())).toEqual([
      "CP-1",
      "CP-2",
      "CP-3",
      "CP-1",
      "CP-2",
      "CP-3",
    ]);
  }, 30_000);

  it("refuses a target in the past and serialises concurrent advances", async () => {
    const time = createSteppedTime({ start: ORIGIN });
    await expect(time.advance({ to: ORIGIN - 1 })).rejects.toThrow(RangeError);
    const a = time.advance({ by: 1000 });
    const b = time.advance({ by: 1000 });
    expect((await a).now).toBe(ORIGIN + 1000);
    expect((await b).now).toBe(ORIGIN + 2000);
  });

  it("does not stop time for good on one unanswered CALL: it is given up, times out on the clock, and other stations go on", async () => {
    const dead = startCsms(null);
    const live = startCsms(0);
    stop.push(dead.stop, live.stop);
    const time = createSteppedTime({ start: ORIGIN });
    const a = station(time, "CP-DEAD", dead.url);
    const b = station(time, "CP-LIVE", live.url);
    a.connect();
    b.connect();
    const first = await time.settle({ budgetMs: 150 });
    expect(first.settled).toBe(false);
    const stuck = first.outstanding?.find((o) => o.cpId === "CP-DEAD");
    expect(stuck).toMatchObject({
      direction: "outbound",
      action: "BootNotification",
      gaveUp: false,
    });
    // The budget was spent twice on it: it is given up, and time moves.
    const second = await time.advance({ by: 60_000 }, { budgetMs: 150 });
    expect(second.settled).toBe(false);
    const started = Date.now();
    let now = second.now;
    for (let i = 0; i < 6; i++) {
      const r = await time.advance({ by: 60_000 }, { budgetMs: 2000 });
      expect(r.settled).toBe(true);
      now = r.now;
    }
    // Neither the dead station nor the later calls cost another budget.
    expect(Date.now() - started).toBeLessThan(1500);
    expect(now).toBeGreaterThanOrEqual(ORIGIN + 6 * 60_000);
    // The call timed out on the simulated clock: the station went on.
    const left = (await time.settle()).outstanding ?? [];
    expect(left.some((o) => o.messageId === stuck?.messageId)).toBe(false);
    // The other station kept working through all of it.
    expect(
      live.calls.filter((c) => c.frame[2] === "Heartbeat").length,
    ).toBeGreaterThan(0);
    expect(b.isOnline()).toBe(true);
  }, 30_000);

  it("a second advance to the same target after settled=false writes the frames of one uninterrupted advance", async () => {
    const run = async (budgetMs: number, loop: boolean): Promise<string[]> => {
      const csms = startCsms(15);
      const time = createSteppedTime({ start: ORIGIN });
      const cp = station(time, "CP-SPLIT", csms.url);
      cp.connect();
      await time.settle({ budgetMs: 10_000 });
      cp.startTransaction("TAG-1", 1);
      await time.settle({ budgetMs: 10_000 });
      const to = ORIGIN + 10 * 60_000;
      let r = await time.advance({ to }, { budgetMs, giveUpAfter: 1000 });
      let rounds = 1;
      while (loop && !(r.settled && r.now === to)) {
        r = await time.advance({ to }, { budgetMs, giveUpAfter: 1000 });
        rounds++;
      }
      if (loop) expect(rounds).toBeGreaterThan(1);
      expect(r.now).toBe(to);
      const raw = csms.calls.map((c) => JSON.stringify(c.frame));
      csms.stop();
      return raw;
    };
    const whole = await run(60_000, false);
    const split = await run(6, true);
    expect(split).toEqual(whole);
  }, 60_000);

  it("counts a CALL the station received and has not answered as not quiet, and gives it up like an outbound one", async () => {
    const listeners: Array<(d: "sent" | "received", raw: string) => void> = [];
    const fake = {
      id: "FAKE",
      isOnline: () => true,
      isWebSocketConnected: true,
      callsAwaitingAnswer: [] as string[],
      onWireFrame: (l: (d: "sent" | "received", raw: string) => void) => {
        listeners.push(l);
        return () => listeners.splice(listeners.indexOf(l), 1);
      },
    };
    const time = createSteppedTime({ start: ORIGIN });
    time.attach(fake);
    const emit = (d: "sent" | "received", raw: string) =>
      listeners.forEach((l) => l(d, raw));
    // A handler that takes wall time to answer.
    emit("received", JSON.stringify([2, "in-1", "Reset", {}]));
    setTimeout(() => emit("sent", JSON.stringify([3, "in-1", {}])), 60);
    const started = Date.now();
    const r = await time.settle({ budgetMs: 5000 });
    expect(r.settled).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
    // One that is never answered: two budgets, then given up and not waited for.
    emit("received", JSON.stringify([2, "in-2", "Reset", {}]));
    const one = await time.settle({ budgetMs: 40 });
    expect(one.settled).toBe(false);
    expect(one.outstanding?.[0]).toMatchObject({
      direction: "inbound",
      messageId: "in-2",
      gaveUp: false,
    });
    const two = await time.settle({ budgetMs: 40 });
    expect(two.settled).toBe(false);
    const three = await time.advance({ by: 1000 }, { budgetMs: 5000 });
    expect(three.settled).toBe(true);
    expect(three.now).toBe(ORIGIN + 1000);
    expect(three.outstanding?.[0]).toMatchObject({
      messageId: "in-2",
      gaveUp: true,
    });
    emit("sent", JSON.stringify([3, "in-2", {}]));
    expect((await time.settle()).outstanding).toBeUndefined();
  });

  it("a long silent line does not grow the map of sent CALLs, and a message sent again under its id is tracked again", async () => {
    const listeners: Array<(d: "sent" | "received", raw: string) => void> = [];
    const fake = {
      id: "SILENT",
      isOnline: () => true,
      isWebSocketConnected: true,
      callsAwaitingAnswer: [] as string[],
      onWireFrame: (l: (d: "sent" | "received", raw: string) => void) => {
        listeners.push(l);
        return () => undefined;
      },
    };
    const time = createSteppedTime({ start: ORIGIN });
    time.attach(fake);
    const emit = (d: "sent" | "received", raw: string) =>
      listeners.forEach((l) => l(d, raw));
    const size = () =>
      (
        time as unknown as { outbound: Map<string, Map<string, unknown>> }
      ).outbound.get("SILENT")?.size;
    // Hours of CALLs the station wrote and then dropped without an answer:
    // it no longer lists them as awaiting.
    for (let hour = 0; hour < 5; hour++) {
      for (let i = 0; i < 200; i++) {
        emit("sent", JSON.stringify([2, `m-${hour}-${i}`, "Heartbeat", {}]));
      }
      await time.advance({ by: HOUR }, { budgetMs: 1000 });
      expect(size()).toBeLessThanOrEqual(200);
    }
    await time.advance({ by: 1 }, { budgetMs: 1000 });
    expect(size()).toBe(0);
    // A kept message goes out again under the same id and is awaited again.
    emit("sent", JSON.stringify([2, "kept-1", "StopTransaction", {}]));
    fake.callsAwaitingAnswer = ["kept-1"];
    const r = await time.settle({ budgetMs: 30 });
    expect(r.outstanding?.[0]).toMatchObject({
      messageId: "kept-1",
      action: "StopTransaction",
    });
    emit("received", JSON.stringify([3, "kept-1", {}]));
    fake.callsAwaitingAnswer = [];
    expect(size()).toBe(0);
  });

  it("detaching an older station does not drop the tracking of a newer one under the same id", async () => {
    const make = () => {
      const listeners: Array<(d: "sent" | "received", raw: string) => void> =
        [];
      return {
        listeners,
        station: {
          id: "SAME",
          isOnline: () => true,
          isWebSocketConnected: true,
          callsAwaitingAnswer: [] as string[],
          onWireFrame: (l: (d: "sent" | "received", raw: string) => void) => {
            listeners.push(l);
            return () => undefined;
          },
        },
      };
    };
    const time = createSteppedTime({ start: ORIGIN });
    const older = make();
    const detachOlder = time.attach(older.station);
    const newer = make();
    time.attach(newer.station);
    newer.listeners.forEach((l) =>
      l("received", JSON.stringify([2, "x-1", "Reset", {}])),
    );
    detachOlder();
    const r = await time.settle({ budgetMs: 30 });
    expect(r.settled).toBe(false);
    expect(r.outstanding?.[0]?.messageId).toBe("x-1");
  });

  it("ignoreUnanswered: an ignored station is not waited for, its MessageTimeout fires at the simulated instant, and two runs write the same frames", async () => {
    const run = async (): Promise<string[]> => {
      const csms = startCsms(null);
      const time = createSteppedTime({ start: ORIGIN });
      const cp = station(time, "CP-SILENT", csms.url);
      cp.connect();
      while (!cp.isOnline()) await new Promise((r) => setTimeout(r, 5));
      const ignore = { ignoreUnanswered: ["CP-SILENT"], budgetMs: 5000 };
      const t0 = Date.now();
      const early = await time.advance({ by: 29_000 }, ignore);
      expect(early.settled).toBe(true);
      expect(early.now).toBe(ORIGIN + 29_000);
      const boot = early.outstanding?.find(
        (o) => o.action === "BootNotification",
      );
      expect(boot).toMatchObject({ cpId: "CP-SILENT", ignored: true });
      // 30 s MessageTimeout: not yet at 29 s, fired by 31 s.
      const late = await time.advance({ by: 2000 }, ignore);
      expect(late.settled).toBe(true);
      expect(
        late.outstanding?.some((o) => o.messageId === boot?.messageId) ?? false,
      ).toBe(false);
      const more = await time.advance({ by: 5 * 60_000 }, ignore);
      expect(more.settled).toBe(true);
      // No wall-clock budget decided anything.
      expect(Date.now() - t0).toBeLessThan(2000);
      await new Promise((r) => setTimeout(r, 50));
      const raw = csms.calls.map((c) => JSON.stringify(c.frame));
      csms.stop();
      return raw;
    };
    const first = await run();
    for (const off of stop.splice(0)) off();
    const second = await run();
    expect(first.length).toBeGreaterThan(0);
    expect(second).toEqual(first);
  }, 30_000);

  it("looks only at the stations that did something after an instant", async () => {
    const time = createSteppedTime({ start: ORIGIN });
    let looks = 0;
    for (let i = 0; i < 100; i++) {
      time.attach({
        id: `IDLE${i}`,
        isOnline: () => {
          looks++;
          return true;
        },
        isWebSocketConnected: true,
        callsAwaitingAnswer: [],
        onWireFrame: () => () => undefined,
      });
    }
    let ticks = 0;
    time.clockFor("IDLE0").setInterval(() => ticks++, 1000);
    await time.advance({ by: HOUR });
    expect(ticks).toBe(3600);
    // Every station a few times per advance, the ticking one per instant.
    expect(looks).toBeLessThan(100 * 10 + 3600 * 4);
  });
});

describe("stepped time with several CSMSs in one process", () => {
  it("names the blocking station and lets the others go on, the same identity on two CSMSs", async () => {
    const fast = startCsms(0);
    const slow = startCsms(60);
    const dead = startCsms(null);
    stop.push(fast.stop, slow.stop, dead.stop);
    const time = createSteppedTime({ start: ORIGIN });
    const stations = [
      station(time, "fast-1", fast.url, "OCPP-1.6J", "CP001"),
      station(time, "slow-1", slow.url, "OCPP-1.6J", "CP001"),
      station(time, "dead-1", dead.url, "OCPP-1.6J", "CP001"),
      station(time, "fast-2", fast.url, "OCPP-1.6J", "CP002"),
    ];
    for (const cp of stations) cp.connect();
    // The dead CSMS never answers BootNotification: settle names its station.
    const first = await time.settle({ budgetMs: 400 });
    expect(first.settled).toBe(false);
    expect(first.outstanding?.map((o) => o.cpId)).toEqual(["dead-1"]);
    expect(first.outstanding?.[0]).toMatchObject({
      direction: "outbound",
      action: "BootNotification",
    });
    // The wire carries the identity, not the process key.
    expect(fast.calls.map((c) => c.path).sort()).toEqual(
      expect.arrayContaining(["/CP001", "/CP002"]),
    );
    expect(slow.calls.every((c) => c.path === "/CP001")).toBe(true);
    expect(dead.calls.every((c) => c.path === "/CP001")).toBe(true);
    // Ignoring it, the others go on; it stays listed, marked ignored.
    const t0 = Date.now();
    const short = await time.advance(
      { by: 5000 },
      { ignoreUnanswered: ["dead-1"], budgetMs: 5000 },
    );
    expect(short.settled).toBe(true);
    expect(short.outstanding?.map((o) => [o.cpId, o.ignored])).toEqual([
      ["dead-1", true],
    ]);
    // Through a simulated hour: its MessageTimeout fires on the clock.
    const later = await time.advance(
      { by: HOUR },
      { ignoreUnanswered: ["dead-1"], budgetMs: 5000 },
    );
    expect(later.settled).toBe(true);
    expect(later.now).toBe(ORIGIN + 5000 + HOUR);
    expect(Date.now() - t0).toBeLessThan(4000);
    // Heartbeats of the live stations kept going on their own CSMSs.
    expect(
      actions(fast).filter((a) => a === "Heartbeat").length,
    ).toBeGreaterThan(0);
    expect(
      actions(slow).filter((a) => a === "Heartbeat").length,
    ).toBeGreaterThan(0);
  }, 30_000);
});
