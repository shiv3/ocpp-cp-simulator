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
    {},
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
});
