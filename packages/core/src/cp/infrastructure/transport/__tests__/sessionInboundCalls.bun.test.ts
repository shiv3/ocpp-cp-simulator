import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import { bootedChargePoint } from "./stationHarness";

/**
 * Lot 8 of the migration to ocpp-ts, through the station's real inbound
 * pipeline: the SDK session admits the CSMS's CALLs and the station answers
 * each one itself, once, with its own bytes. The rows a unit test of the
 * session cannot hold: a reused id while the first CALL is still in flight
 * (which the SDK would drop or answer GenericError itself), many CALLs at
 * once, and the CALLs of a connection that replaced another.
 */
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function booted(version = "OCPP-1.6J"): Promise<{
  csms: MockCsms;
  cp: ChargePoint;
}> {
  const csms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = await bootedChargePoint(csms, "CP-INBOUND", version);
  cleanups.push(() => cp.disconnect());
  return { csms, cp };
}

/** The station's replies (CALLRESULT or CALLERROR) to the CALL `id`. */
const repliesTo = (csms: MockCsms, id: string): OcppFrame[] =>
  csms.received.filter(
    (f) => (f[0] === 3 || f[0] === 4) && (f[1] as string) === id,
  );

const until = async (check: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 10));
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the CSMS's CALLs on an ocpp-ts session", () => {
  it("are answered by the station, valid or not, once each", async () => {
    const { csms } = await booted();
    csms.send([2, "valid", "GetConfiguration", { key: ["HeartbeatInterval"] }]);
    csms.send([2, "invalid", "Reset", { type: "Immediate" }]);
    await until(
      () =>
        repliesTo(csms, "valid").length === 1 &&
        repliesTo(csms, "invalid").length === 1,
    );
    await pause(100);
    expect(repliesTo(csms, "valid")).toHaveLength(1);
    expect(repliesTo(csms, "valid")[0]![0]).toBe(3);
    // Whatever the station's inbound validation answers, it is the station's
    // one answer: the SDK took it in through `onInvalidCall`.
    expect(repliesTo(csms, "invalid")).toHaveLength(1);
  }, 10_000);

  for (const [what, again] of [
    ["the same CALL", [2, "same", "DataTransfer", { vendorId: "hold" }]],
    ["another CALL", [2, "same", "DataTransfer", { vendorId: "other" }]],
  ] as const) {
    it(`hands the station ${what} under an id still in flight, and the SDK answers none`, async () => {
      const { csms, cp } = await booted();
      // What the station's own inbound dispatch read, in order.
      const read: string[] = [];
      const info = cp.logger.info.bind(cp.logger);
      cp.logger.info = ((message: string, type: never) => {
        if (message.startsWith('Received: [2,"same"')) read.push(message);
        info(message, type);
      }) as never;
      // The station holds its answer to the first CALL until `release`.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let handled = 0;
      cp.loadBehavior({
        api: 1,
        id: "hold",
        onCall: {
          DataTransfer: {
            mode: "replace",
            handle: async () => {
              if (handled++ === 0) await held;
              return { response: { status: "Accepted" } };
            },
          },
        },
      });
      csms.send([2, "same", "DataTransfer", { vendorId: "hold" }]);
      await until(() => handled === 1);
      csms.send([...again]);
      // The SDK would have dropped the second one unseen, or answered it
      // GenericError itself: the station reads it, and judges it.
      await until(() => read.length === 2);
      expect(read).toHaveLength(2);
      await pause(100);
      expect(
        repliesTo(csms, "same").filter((f) => f[0] === 4 && f[3] === ""),
      ).toEqual([]);
      release();
      await until(() =>
        repliesTo(csms, "same").some(
          (f) => f[0] === 3 && JSON.stringify(f[2]) === '{"status":"Accepted"}',
        ),
      );
      expect(repliesTo(csms, "same").length).toBeGreaterThanOrEqual(1);
    }, 10_000);
  }

  it("answers forty CALLs sent at once", async () => {
    const { csms } = await booted();
    const ids = Array.from({ length: 40 }, (_, i) => `many-${i}`);
    for (const id of ids) {
      csms.send([2, id, "GetConfiguration", { key: ["HeartbeatInterval"] }]);
    }
    await until(() => ids.every((id) => repliesTo(csms, id).length === 1));
    expect(ids.filter((id) => repliesTo(csms, id).length !== 1)).toEqual([]);
  }, 10_000);

  it("answers a CALL whose dispatch throws, then the next CALLs, that id included", async () => {
    const { csms, cp } = await booted();
    const socket = (cp as unknown as { _webSocket: Record<string, unknown> })
      ._webSocket;
    // The station's own dispatch throws, synchronously, for one CALL.
    const dispatch = (socket.dispatchClaimed as (raw: string) => void).bind(
      socket,
    );
    socket.dispatchClaimed = (raw: string) => {
      if (raw.includes('"throws"')) throw new Error("the dispatch failed");
      dispatch(raw);
    };
    csms.send([
      2,
      "throws",
      "GetConfiguration",
      { key: ["HeartbeatInterval"] },
    ]);
    await until(() => repliesTo(csms, "throws").length === 1);
    // The SDK answers it, since the station could not: never left pending.
    expect(repliesTo(csms, "throws")).toHaveLength(1);
    expect(repliesTo(csms, "throws")[0]![0]).toBe(4);
    socket.dispatchClaimed = dispatch;
    csms.send([2, "next", "GetConfiguration", { key: ["HeartbeatInterval"] }]);
    // Its id is free again: the station answers a later CALL of it.
    csms.send([
      2,
      "throws",
      "GetConfiguration",
      { key: ["HeartbeatInterval"] },
    ]);
    await until(
      () =>
        repliesTo(csms, "next").length === 1 &&
        repliesTo(csms, "throws").length === 2,
    );
    expect(repliesTo(csms, "next").map((f) => f[0])).toEqual([3]);
    expect(repliesTo(csms, "throws").map((f) => f[0])).toEqual([4, 3]);
  }, 10_000);

  /** A CALL every version answers with a CALLRESULT, and a reconnect. */
  const RECONNECTS = [
    ["OCPP-1.6J", ["GetConfiguration", { key: ["HeartbeatInterval"] }]],
    [
      "OCPP-2.0.1",
      [
        "GetVariables",
        {
          getVariableData: [
            {
              component: { name: "OCPPCommCtrlr" },
              variable: { name: "HeartbeatInterval" },
            },
          ],
        },
      ],
    ],
  ] as const;

  /**
   * Drops the connection and waits for the next one. A 1.6 station boots
   * again, which this accepts; a 2.x one with unchanged boot data does not
   * (#702).
   */
  const reconnect = async (csms: MockCsms) => {
    csms.closeCurrentConnection(1011);
    await until(() => csms.connections().length === 2, 8_000);
    const boots = () =>
      csms.received.filter((f) => f[0] === 2 && f[2] === "BootNotification");
    await until(() => boots().length === 2, 1_000);
    const boot = boots()[1];
    if (boot !== undefined) {
      csms.replyCallResult(boot[1] as string, {
        status: "Accepted",
        currentTime: "2026-09-17T00:00:00.000Z",
        interval: 300,
      });
    }
    await pause(200);
  };

  /** A DataTransfer behavior that never answers the first `held` CALLs. */
  const holding = (cp: ChargePoint, held: number) => {
    const seen = { handled: 0 };
    cp.loadBehavior({
      api: 1,
      id: "hold-forever",
      onCall: {
        DataTransfer: {
          mode: "replace",
          handle: async () => {
            if (seen.handled++ < held) await new Promise(() => {});
            return { response: { status: "Accepted" } };
          },
        },
      },
    });
    return seen;
  };

  for (const [version, call] of RECONNECTS) {
    it(`answers an id the dropped connection still held, on the next one (${version})`, async () => {
      const { csms, cp } = await booted(version);
      // The station never answers the first DataTransfer: its id stays held.
      const seen = holding(cp, 1);
      csms.send([2, "kept", "DataTransfer", { vendorId: "hold" }]);
      await until(() => seen.handled === 1);
      await reconnect(csms);
      // The new connection holds nothing of the old one's.
      csms.send([2, "kept", "DataTransfer", { vendorId: "again" }]);
      await until(() => repliesTo(csms, "kept").length === 1);
      expect(seen.handled).toBe(2);
      expect(repliesTo(csms, "kept").map((f) => [f[0], f[2]])).toEqual([
        [3, { status: "Accepted" }],
      ]);
    }, 15_000);

    it(`answers the CALLs of the connection that replaced a dropped one (${version})`, async () => {
      const { csms } = await booted(version);
      await reconnect(csms);
      csms.send([2, "after", ...call]);
      await until(() => repliesTo(csms, "after").length === 1);
      expect(repliesTo(csms, "after").map((f) => f[0])).toEqual([3]);
    }, 15_000);

    // A dropped connection's CALLs end with it: the SDK's handler of a CALL
    // the station never answered settles, rather than staying a handler that
    // outlived its connection (the SDK refuses every later CALL of the
    // station once 64 of those are left, `maxOrphanedPerIdentity`). Two paths
    // end it, each enough alone: the close abandons the open exchanges
    // (`abandonAll`), and the opener ends the session's CALLs (`endCalls`).
    it(`ends the CALL a dropped connection held (${version})`, async () => {
      const { csms, cp } = await booted(version);
      const inbound = (
        cp as unknown as {
          _webSocket: {
            sessionInbound: {
              handle: (...args: unknown[]) => Promise<void>;
            };
          };
        }
      )._webSocket.sessionInbound;
      const handle = inbound.handle.bind(inbound);
      const state = { held: "open" as "open" | "settled" };
      inbound.handle = (...args) => {
        const outcome = handle(...args);
        if (args[1] === "held")
          void outcome.finally(() => (state.held = "settled"));
        return outcome;
      };
      const seen = holding(cp, 1);
      csms.send([2, "held", "DataTransfer", { vendorId: "hold" }]);
      await until(() => seen.handled === 1);
      await pause(100);
      expect(state.held).toBe("open");
      csms.closeCurrentConnection(1011);
      await until(() => state.held === "settled", 1_000);
      expect(state.held).toBe("settled");
      expect(repliesTo(csms, "held")).toEqual([]);
    }, 15_000);
  }

  for (const [version, call] of [
    ["OCPP-1.6J", ["GetConfiguration", { key: ["HeartbeatInterval"] }]],
    [
      "OCPP-2.0.1",
      [
        "GetVariables",
        {
          getVariableData: [
            {
              component: { name: "OCPPCommCtrlr" },
              variable: { name: "HeartbeatInterval" },
            },
          ],
        },
      ],
    ],
  ] as const) {
    it(`answers once, InternalError, a ${version} CALL whose gate throws after its exchange opened`, async () => {
      const { csms, cp } = await booted(version);
      // The gate announces the CALL to the station (`notifyIncomingCall`)
      // after the exchange opened and before any handler runs: a throw there
      // used to be logged by the frame dispatch and leave the CALL held, with
      // no answer from the station nor from the SDK.
      const notify = cp.notifyIncomingCall.bind(cp);
      cp.notifyIncomingCall = (action, payload, messageId) => {
        if (messageId === "gate") throw new Error("the gate failed");
        notify(action, payload, messageId);
      };
      csms.send([2, "gate", ...call]);
      await until(() => repliesTo(csms, "gate").length === 1);
      await pause(200);
      // The station's exchange answered it; the SDK did not answer again.
      expect(repliesTo(csms, "gate")).toEqual([
        [4, "gate", "InternalError", "the gate failed", {}],
      ]);
      // Its id is free again.
      cp.notifyIncomingCall = notify;
      csms.send([2, "gate", ...call]);
      await until(() => repliesTo(csms, "gate").length === 2);
      expect(repliesTo(csms, "gate")[1]![0]).toBe(3);
    }, 10_000);
  }

  for (const [version, call] of [
    ["OCPP-1.6J", ["GetConfiguration", { key: ["HeartbeatInterval"] }]],
    [
      "OCPP-2.0.1",
      [
        "GetVariables",
        {
          getVariableData: [
            {
              component: { name: "OCPPCommCtrlr" },
              variable: { name: "HeartbeatInterval" },
            },
          ],
        },
      ],
    ],
  ] as const) {
    it(`has the SDK answer a ${version} CALL whose station dispatch throws before any exchange opened`, async () => {
      const { csms, cp } = await booted(version);
      // The engine's tap reads the CALL in `handleCall`, before its exchange
      // opens. A throw there used to be logged by the frame dispatch (and, on
      // 1.6, dropped with the async handler's promise) and read as a CALL the
      // station chose to leave unanswered.
      type Observe = (event: { type: string; messageId?: string }) => void;
      const engine = (cp as unknown as { engine: { observe: Observe } }).engine;
      const observe = engine.observe.bind(engine);
      engine.observe = (event) => {
        if (event.type === "callReceived" && event.messageId === "early") {
          throw new Error("before the exchange");
        }
        observe(event);
      };
      csms.send([2, "early", ...call]);
      await until(() => repliesTo(csms, "early").length === 1);
      await pause(200);
      const replies = repliesTo(csms, "early");
      expect(replies).toHaveLength(1);
      expect(replies[0]![0]).toBe(4);
      expect(replies[0]![2]).toBe("InternalError");
    }, 10_000);
  }
});
