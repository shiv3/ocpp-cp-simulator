// A CALL a station decided not to answer (yet) must not hold the stepped clock
// (#1785); one whose answer is only slow must.
import { afterEach, describe, expect, it } from "bun:test";
import type { ServerWebSocket } from "bun";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createSteppedTime, type SteppedTime } from "../steppedTime";

const ORIGIN = Date.parse("2031-02-03T04:00:00Z");
/** Far above what an advance needs, far below the default budget of 10 s. */
const SOON = 2_000;

let stop: Array<() => void> = [];
afterEach(() => {
  for (const f of stop) f();
  stop = [];
});

interface World {
  time: SteppedTime;
  cp: ChargePoint;
  /** Send a CALL and wait until the station has read it. */
  ask(id: string, action: string, payload?: object): Promise<void>;
  /** The answers the CSMS got, by message id. */
  answers: Map<string, unknown[]>;
}

async function world(
  options: { version?: string; boot?: string } = {},
): Promise<World> {
  const { version = "OCPP-1.6J", boot = "Accepted" } = options;
  const answers: World["answers"] = new Map();
  let socket: ServerWebSocket<unknown> | undefined;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) =>
      srv.upgrade(req, {
        headers: {
          "sec-websocket-protocol":
            req.headers.get("sec-websocket-protocol")?.split(",")[0] ?? "",
        },
      })
        ? undefined
        : new Response(null, { status: 426 }),
    websocket: {
      open: (ws) => void (socket = ws),
      message: (ws, raw) => {
        const frame = JSON.parse(String(raw)) as unknown[];
        if (frame[0] !== 2) {
          answers.set(frame[1] as string, frame);
          return;
        }
        const payload =
          frame[2] === "BootNotification"
            ? {
                status: boot,
                currentTime: new Date(ORIGIN).toISOString(),
                interval: 300,
              }
            : {};
        ws.send(JSON.stringify([3, frame[1], payload]));
      },
    },
  });
  const time = createSteppedTime({ start: ORIGIN });
  const cp = createChargePoint(
    "CP",
    DefaultBootNotification,
    1,
    `ws://127.0.0.1:${server.port}/`,
    null,
    { enabled: false, interval: 60, value: 0 },
    null,
    {},
    [],
    version,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { clock: time.clockFor("CP"), seed: "t" },
  );
  cp.events.on("error", () => undefined);
  const detach = time.attach(cp);
  stop.push(() => {
    detach();
    cp.disconnect();
    server.stop(true);
  });
  cp.connect();
  expect((await time.settle()).settled).toBe(true);
  return {
    time,
    cp,
    answers,
    ask: (id, action, payload = {}) =>
      new Promise<void>((resolve) => {
        const off = cp.onWireFrame((direction, raw) => {
          if (direction !== "received" || !raw.includes(`"${id}"`)) return;
          off();
          setTimeout(resolve, 5);
        });
        socket!.send(JSON.stringify([2, id, action, payload]));
      }),
  };
}

async function timed<T>(work: Promise<T>): Promise<[T, number]> {
  const from = performance.now();
  const value = await work;
  return [value, performance.now() - from];
}

const SILENT: Array<{
  name: string;
  options?: Parameters<typeof world>[0];
  arrange?: (cp: ChargePoint) => void;
}> = [
  { name: "a Rejected boot (1.6 §4.2)", options: { boot: "Rejected" } },
  {
    name: "an inbound policy that ignores the action",
    arrange: (cp) => cp.setInboundCallPolicy("ClearCache", { kind: "ignore" }),
  },
  {
    name: "an inbound policy on 2.0.1",
    options: { version: "OCPP-2.0.1" },
    arrange: (cp) => cp.setInboundCallPolicy("ClearCache", { kind: "ignore" }),
  },
  {
    name: "a response override without an answer",
    arrange: (cp) => cp.armResponse("ClearCache", { mode: "noAnswer" }),
  },
  {
    name: "a behavior that gives no response",
    arrange: (cp) =>
      cp.loadBehavior({
        api: 1,
        id: "mute",
        onCall: {
          ClearCache: { mode: "replace", handle: () => ({ noResponse: true }) },
        },
      }),
  },
];

describe("a CALL the station leaves unanswered on purpose (#1785)", () => {
  for (const { name, options, arrange } of SILENT) {
    it(`does not hold an advance: ${name}`, async () => {
      const w = await world(options);
      arrange?.(w.cp);
      await w.ask("quiet-1", "ClearCache");
      const [r, took] = await timed(w.time.advance({ by: 1000 }));
      expect(r.settled).toBe(true);
      expect(r.now).toBe(ORIGIN + 1000);
      expect(r.outstanding).toBeUndefined();
      expect(took).toBeLessThan(SOON);
      expect(w.answers.has("quiet-1")).toBe(false);
    }, 30_000);
  }

  it("does not hold an advance when the decision comes while it waits", async () => {
    const w = await world();
    w.cp.loadBehavior({
      api: 1,
      id: "mute-later",
      onCall: {
        ClearCache: {
          mode: "replace",
          handle: async () => {
            await new Promise((resolve) => setTimeout(resolve, 150));
            return { noResponse: true };
          },
        },
      },
    });
    await w.ask("quiet-1", "ClearCache");
    const [r, took] = await timed(w.time.advance({ by: 1000 }));
    expect(r.settled).toBe(true);
    expect(r.outstanding).toBeUndefined();
    expect(took).toBeGreaterThan(100);
    expect(took).toBeLessThan(SOON);
  }, 30_000);
});

describe("a CALL whose answer the station holds back on its own clock", () => {
  it("lets time go on, and the answer goes out at its instant", async () => {
    const w = await world();
    w.cp.armResponse("ClearCache", { mode: "delay", delayMs: 5_000 });
    await w.ask("held-1", "ClearCache");
    const [early, took] = await timed(w.time.advance({ by: 4_999 }));
    expect(early.settled).toBe(true);
    expect(early.now).toBe(ORIGIN + 4_999);
    expect(early.sent).toBe(0);
    expect(took).toBeLessThan(SOON);
    expect((await w.time.advance({ by: 1 })).sent).toBe(1);
  }, 30_000);
});

describe("a CALL whose answer is only slow", () => {
  it("is waited for, before time moves", async () => {
    const w = await world();
    let answeredAt = 0;
    w.cp.loadBehavior({
      api: 1,
      id: "slow",
      onCall: {
        ClearCache: {
          mode: "replace",
          handle: async () => {
            await new Promise((resolve) => setTimeout(resolve, 300));
            answeredAt = w.time.now();
            return { response: { status: "Accepted" } };
          },
        },
      },
    });
    await w.ask("slow-1", "ClearCache");
    const pending = await w.time.advance({ by: 1000 }, { budgetMs: 50 });
    expect(pending.settled).toBe(false);
    expect(pending.outstanding).toMatchObject([
      { direction: "inbound", messageId: "slow-1", action: "ClearCache" },
    ]);
    const r = await w.time.advance({ to: ORIGIN + 1000 });
    expect(r.settled).toBe(true);
    expect(r.sent).toBe(1);
    expect(answeredAt).toBe(ORIGIN);
  }, 30_000);
});

describe("a station attached again", () => {
  it("is listened to once, and not at all after it is detached", () => {
    const live = { frames: 0, decisions: 0 };
    const listen = (what: keyof typeof live) => () => {
      live[what]++;
      return () => void live[what]--;
    };
    const station = {
      id: "CP",
      isOnline: () => true,
      isWebSocketConnected: true,
      callsAwaitingAnswer: [],
      onWireFrame: listen("frames"),
      events: { on: listen("decisions") },
    };
    const time = createSteppedTime({ start: ORIGIN });
    time.attach(station);
    const detach = time.attach(station);
    expect(live).toEqual({ frames: 1, decisions: 1 });
    detach();
    expect(live).toEqual({ frames: 0, decisions: 0 });
  });
});
