import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotTransmittedError } from "@open-ocpp-stack/ocpp-ts/rpc";
import type {
  ClientAdapter,
  ClientOutcome,
  ClientSocket,
  SocketListener,
} from "@open-ocpp-stack/ocpp-ts/transports/websocket";
import type { ResolvedNetworkSimConfig } from "../config";
import { simulatedLink } from "../simulatedLink";

/** An inner adapter whose sockets record what reaches them. */
function fakeAdapter(
  options: { completes?: boolean; bufferedAmount?: number } = {},
) {
  const sockets: Array<{
    sent: string[];
    readyState: number;
    listener?: SocketListener;
    terminated: boolean;
    closed?: { code: number; reason?: string };
    refuse: boolean;
    /** Thrown by `send` and `sendWithCompletion`, when set. */
    refuseWith?: unknown;
    /** Thrown by the next `send` or `sendWithCompletion` only, when set. */
    refuseOnce?: unknown;
    /** With `completes`: the completions the socket has not given yet. */
    writes: Array<(error?: unknown) => void>;
  }> = [];
  const adapter: ClientAdapter = {
    open(_url, _protocols, _limits, done: (outcome: ClientOutcome) => void) {
      const state = {
        sent: [] as string[],
        readyState: 1,
        listener: undefined as SocketListener | undefined,
        terminated: false,
        closed: undefined as { code: number; reason?: string } | undefined,
        refuse: false,
        refuseWith: undefined as unknown,
        refuseOnce: undefined as unknown,
        writes: [] as Array<(error?: unknown) => void>,
      };
      sockets.push(state);
      const socket: ClientSocket = {
        protocol: "ocpp1.6",
        get readyState() {
          return state.readyState;
        },
        bufferedAmount: options.bufferedAmount,
        send(text) {
          if (state.refuseWith !== undefined) throw state.refuseWith;
          if (state.refuseOnce !== undefined) {
            const once = state.refuseOnce;
            state.refuseOnce = undefined;
            throw once;
          }
          if (state.refuse) throw new Error("refused by the runtime");
          state.sent.push(text);
        },
        ...(options.completes === true && {
          sendWithCompletion(text: string, done: (error?: unknown) => void) {
            if (state.refuseWith !== undefined) throw state.refuseWith;
            state.sent.push(text);
            state.writes.push(done);
          },
        }),
        close(code, reason) {
          state.closed = { code, reason };
        },
        terminate() {
          state.terminated = true;
        },
        listen(listener) {
          state.listener = listener;
        },
      };
      done({ kind: "open", socket });
      return () => {};
    },
  };
  return { adapter, sockets };
}

const listener = (): SocketListener & { texts: string[]; closes: number } => {
  const texts: string[] = [];
  const state = { texts, closes: 0 };
  return Object.assign(state, {
    text: (data: string) => void texts.push(data),
    binary: () => {},
    oversized: () => {},
    close: () => void (state.closes += 1),
    error: () => {},
    pong: () => {},
  });
};

const open = (adapter: ClientAdapter): ClientSocket => {
  let opened: ClientSocket | undefined;
  adapter.open("ws://csms", ["ocpp1.6"], { maxFrameBytes: 1 << 20 }, (o) => {
    if (o.kind === "open") opened = o.socket;
  });
  if (opened === undefined) throw new Error("not opened");
  return opened;
};

const latency = (delayMs: number): ResolvedNetworkSimConfig => ({
  enabled: true,
  seed: 1,
  rules: {
    slow: {
      type: "latency",
      direction: "both",
      match: { actions: ["Heartbeat"] },
      delayMs,
    },
  },
});

const heartbeat = JSON.stringify([2, "1", "Heartbeat", {}]);
const completion = () => {
  const outcomes: unknown[] = [];
  return { outcomes, done: (error?: unknown) => void outcomes.push(error) };
};

describe("simulatedLink (#1056)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes a text straight through while the simulation is off", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);

    expect(inner.sockets[0]?.sent).toEqual([heartbeat]);
    expect(outcomes).toEqual([undefined]);
  });

  it("completes a held text once it is written", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);
    expect(outcomes).toEqual([]);
    vi.advanceTimersByTime(100);

    expect(inner.sockets[0]?.sent).toEqual([heartbeat]);
    expect(outcomes).toEqual([undefined]);
  });

  it("proves that a text held when the connection closed never left", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const session = listener();
    socket.listen(session);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);
    inner.sockets[0]?.listener?.close(1006, false);

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toBeInstanceOf(NotTransmittedError);
    expect(session.closes).toBe(1);
    vi.advanceTimersByTime(100);
    expect(inner.sockets[0]?.sent).toEqual([]);
  });

  it("proves that a text the link disposed of never left", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);
    link.dispose();

    expect(outcomes[0]).toBeInstanceOf(NotTransmittedError);
  });

  it("proves that a text released to a socket no longer open never left", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);
    const state = inner.sockets[0];
    if (state) state.readyState = 3;
    vi.advanceTimersByTime(100);

    expect(outcomes[0]).toBeInstanceOf(NotTransmittedError);
    expect(state?.sent).toEqual([]);
  });

  it("leaves the outcome unknown when the inner socket refuses the text", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);
    const state = inner.sockets[0];
    if (state) state.refuse = true;
    vi.advanceTimersByTime(100);

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toBeInstanceOf(Error);
    expect(outcomes[0]).not.toBeInstanceOf(NotTransmittedError);
  });

  it("leaves the outcome unknown when the inner socket refuses a text it passes through", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    const socket = open(link.adapter);
    const state = inner.sockets[0];
    if (state) state.refuse = true;
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).not.toBeInstanceOf(NotTransmittedError);
  });

  it("completes a text that a frame fault loses on the wire, as a network would", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.setUpstreamFault(() => null);
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);

    expect(inner.sockets[0]?.sent).toEqual([]);
    expect(outcomes).toEqual([undefined]);
  });

  it("delays a received text before the session reads it", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const session = listener();
    socket.listen(session);

    inner.sockets[0]?.listener?.text(heartbeat);
    expect(session.texts).toEqual([]);
    vi.advanceTimersByTime(100);

    expect(session.texts).toEqual([heartbeat]);
  });

  it("gives a text still held at a close to no later connection", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const first = open(link.adapter);
    const before = listener();
    first.listen(before);
    inner.sockets[0]?.listener?.text(heartbeat);
    inner.sockets[0]?.listener?.close(1006, false);

    const second = open(link.adapter);
    const after = listener();
    second.listen(after);
    vi.advanceTimersByTime(100);

    expect(before.texts).toEqual([]);
    expect(after.texts).toEqual([]);
  });

  it("drops the connection on a disconnect rule and tells the caller its hold", () => {
    const inner = fakeAdapter();
    const onSimulatedDisconnect = vi.fn();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
      onSimulatedDisconnect,
    });
    link.controller.applyConfig({
      enabled: true,
      seed: 1,
      rules: { manual: { type: "manual-disconnect", reconnectDelayMs: 750 } },
    });
    open(link.adapter);

    expect(link.controller.triggerManualDisconnect("manual")).toEqual({
      ok: true,
    });

    expect(onSimulatedDisconnect).toHaveBeenCalledWith(
      750,
      "manual",
      "manual-disconnect",
    );
    expect(inner.sockets[0]?.terminated).toBe(true);
  });

  it("keeps one simulation across the connections of a station", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const first = open(link.adapter);
    first.listen(listener());
    inner.sockets[0]?.listener?.close(1006, false);
    const second = open(link.adapter);
    const { outcomes, done } = completion();

    second.sendWithCompletion?.(heartbeat, done);
    expect(outcomes).toEqual([]);
    vi.advanceTimersByTime(100);

    expect(inner.sockets[1]?.sent).toEqual([heartbeat]);
    expect(outcomes).toEqual([undefined]);
  });

  it("completes a text an inner socket takes with completion only when it says so", () => {
    const inner = fakeAdapter({ completes: true });
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    const socket = open(link.adapter);
    const first = completion();
    const second = completion();

    socket.sendWithCompletion?.(heartbeat, first.done);
    expect(first.outcomes).toEqual([]);
    inner.sockets[0]?.writes[0]?.();
    expect(first.outcomes).toEqual([undefined]);

    link.controller.applyConfig(latency(100));
    socket.sendWithCompletion?.(heartbeat, second.done);
    vi.advanceTimersByTime(200);
    expect(second.outcomes).toEqual([]);
    inner.sockets[0]?.writes[1]?.(new Error("EPIPE"));

    expect(second.outcomes).toHaveLength(1);
    expect(second.outcomes[0]).toBeInstanceOf(Error);
    expect(second.outcomes[0]).not.toBeInstanceOf(NotTransmittedError);
  });

  it("refuses a text over maxBufferedBytes of an inner socket without completion", () => {
    const inner = fakeAdapter({ bufferedAmount: 64 });
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
      maxBufferedBytes: 64,
    });
    const socket = open(link.adapter);
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);

    expect(inner.sockets[0]?.sent).toEqual([]);
    expect(outcomes[0]).toBeInstanceOf(NotTransmittedError);
  });

  it("settles a held text before it terminates the connection", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    socket.listen(listener());
    const held = completion();
    const closing = completion();

    socket.sendWithCompletion?.(heartbeat, held.done);
    socket.terminate?.();
    expect(held.outcomes[0]).toBeInstanceOf(NotTransmittedError);
    socket.sendWithCompletion?.(heartbeat, closing.done);
    socket.close(1000);
    vi.advanceTimersByTime(100);

    expect(closing.outcomes[0]).toBeInstanceOf(NotTransmittedError);
    expect(inner.sockets[0]?.sent).toEqual([]);
  });

  it("throws a refusal the enabled pipeline settles before send returns", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig({ enabled: true, seed: 1, rules: {} });
    const socket = open(link.adapter);
    const state = inner.sockets[0];
    if (state) state.refuse = true;

    expect(() => socket.send(heartbeat)).toThrow();
  });

  it("refuses a text from a connection a later one replaced", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    const first = open(link.adapter);
    first.listen(listener());
    inner.sockets[0]?.listener?.close(1006, false);
    open(link.adapter);
    const { outcomes, done } = completion();

    first.sendWithCompletion?.(heartbeat, done);

    expect(() => first.send(heartbeat)).toThrow(NotTransmittedError);
    expect(outcomes[0]).toBeInstanceOf(NotTransmittedError);
    expect(inner.sockets[1]?.sent).toEqual([]);
  });

  it("refuses every text once disposed, the simulation off too", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    const socket = open(link.adapter);
    link.dispose();
    const { outcomes, done } = completion();

    socket.sendWithCompletion?.(heartbeat, done);

    expect(() => socket.send(heartbeat)).toThrow(NotTransmittedError);
    expect(outcomes[0]).toBeInstanceOf(NotTransmittedError);
    expect(inner.sockets[0]?.sent).toEqual([]);
  });

  it("completes a text the simulation drops without a duplicate's write", () => {
    const inner = fakeAdapter({ completes: true });
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig({
      enabled: true,
      seed: 1,
      rules: {
        twice: {
          type: "duplicate",
          direction: "upstream",
          match: { actions: ["Heartbeat"] },
          probability: 1,
        },
        lost: {
          type: "drop",
          direction: "upstream",
          match: { actions: ["StatusNotification"] },
          probability: 1,
        },
      },
    });
    const socket = open(link.adapter);
    const first = completion();
    const dropped = completion();

    socket.sendWithCompletion?.(heartbeat, first.done);
    socket.sendWithCompletion?.(
      JSON.stringify([2, "2", "StatusNotification", {}]),
      dropped.done,
    );

    expect(inner.sockets[0]?.sent).toEqual([heartbeat, heartbeat]);
    expect(dropped.outcomes).toEqual([undefined]);
    inner.sockets[0]?.writes[1]?.(new Error("EPIPE"));
    expect(dropped.outcomes).toEqual([undefined]);
  });

  it("sends no duplicate of a text the inner socket proved it refused", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig({
      enabled: true,
      seed: 1,
      rules: {
        twice: {
          type: "duplicate",
          direction: "upstream",
          match: { actions: ["Heartbeat"] },
          probability: 1,
        },
      },
    });
    const socket = open(link.adapter);
    const state = inner.sockets[0]!;
    const proven = new NotTransmittedError("not sent");
    // The socket refuses its first write, provably, and takes the next.
    state.refuseOnce = proven;
    const sent = completion();
    const original = state.sent;

    socket.sendWithCompletion?.(heartbeat, sent.done);
    vi.advanceTimersByTime(100);

    expect(sent.outcomes).toEqual([proven]);
    expect(original).toEqual([]);
    // A later send of the same text is the caller's own, and goes out.
    socket.sendWithCompletion?.(heartbeat, () => {});
    vi.advanceTimersByTime(100);
    expect(original.length).toBeGreaterThan(0);
  });

  it("sends a second, identical text queued behind one the inner socket proved it refused", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const socket = open(link.adapter);
    const state = inner.sockets[0]!;
    const proven = new NotTransmittedError("not sent");
    state.refuseOnce = proven;
    const first = completion();
    const second = completion();

    // Two sends of the same text: two transmissions, held together.
    socket.sendWithCompletion?.(heartbeat, first.done);
    socket.sendWithCompletion?.(heartbeat, second.done);
    vi.advanceTimersByTime(200);

    expect(first.outcomes).toEqual([proven]);
    expect(second.outcomes).toEqual([undefined]);
    expect(state.sent).toEqual([heartbeat]);
  });

  it("refuses the held duplicates of a text whose completion proves it unsent", () => {
    const inner = fakeAdapter({ completes: true });
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig({
      enabled: true,
      seed: 1,
      rules: {
        ...latency(100).rules,
        twice: {
          type: "duplicate",
          direction: "upstream",
          match: { actions: ["Heartbeat"] },
          probability: 1,
        },
      },
    });
    const socket = open(link.adapter);
    const state = inner.sockets[0]!;
    const sent = completion();
    const proven = new NotTransmittedError("not sent");

    socket.sendWithCompletion?.(heartbeat, sent.done);
    vi.advanceTimersByTime(100);
    // The original reached the inner socket, which then proves it unsent
    // while the duplicate is still held.
    expect(state.sent).toEqual([heartbeat]);
    state.writes[0]?.(proven);
    vi.advanceTimersByTime(200);

    expect(sent.outcomes).toEqual([proven]);
    expect(state.sent).toEqual([heartbeat]);
  });

  it("refuses the held duplicate of a refused text when the caller sends it again", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig({
      enabled: true,
      seed: 1,
      rules: {
        ...latency(100).rules,
        twice: {
          type: "duplicate",
          direction: "upstream",
          match: { actions: ["Heartbeat"] },
          probability: 1,
        },
      },
    });
    const socket = open(link.adapter);
    const state = inner.sockets[0]!;
    const proven = new NotTransmittedError("not sent");
    state.refuseOnce = proven;
    const first = completion();
    const retry = completion();

    // The caller, told the text never left, sends it again at once: the
    // retry queues behind the original's duplicate, which is still held.
    socket.sendWithCompletion?.(heartbeat, (error) => {
      first.done(error);
      socket.sendWithCompletion?.(heartbeat, retry.done);
    });
    vi.advanceTimersByTime(300);

    expect(first.outcomes).toEqual([proven]);
    expect(retry.outcomes).toEqual([undefined]);
    // The retry and its own duplicate reach the CSMS; the refused
    // original's duplicate never does.
    expect(state.sent).toEqual([heartbeat, heartbeat]);
  });

  it("ends the connection before telling the caller of a disconnect, even when its callback throws", () => {
    const inner = fakeAdapter();
    const seen: Array<{ terminated: boolean; sendThrows: boolean }> = [];
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
      onSimulatedDisconnect: () => {
        let sendThrows = false;
        try {
          socket.send(heartbeat);
        } catch {
          sendThrows = true;
        }
        seen.push({ terminated: inner.sockets[0]!.terminated, sendThrows });
        throw new Error("the callback failed");
      },
    });
    link.controller.applyConfig({
      enabled: true,
      seed: 1,
      rules: { manual: { type: "manual-disconnect", reconnectDelayMs: 750 } },
    });
    const socket = open(link.adapter);

    expect(() => link.controller.triggerManualDisconnect("manual")).toThrow(
      "the callback failed",
    );

    expect(seen).toEqual([{ terminated: true, sendThrows: true }]);
    expect(inner.sockets[0]?.sent).toEqual([]);
    expect(inner.sockets[0]?.terminated).toBe(true);
  });

  it("refuses a connection opened while settling the previous one disposed the link", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    link.controller.applyConfig(latency(100));
    const first = open(link.adapter);
    first.listen(listener());
    // A held text whose settlement disposes the link, which happens when
    // the next connection ends the previous one.
    first.sendWithCompletion?.(heartbeat, () => link.dispose());
    const outcomes: ClientOutcome[] = [];
    link.adapter.open(
      "ws://csms",
      ["ocpp1.6"],
      { maxFrameBytes: 1 << 20 },
      (o) => outcomes.push(o),
    );

    expect(outcomes).toEqual([{ kind: "network" }]);
    expect(inner.sockets[1]?.closed?.code).toBe(1001);
  });

  it("gives a later connection no text its replaced one still reads", () => {
    const inner = fakeAdapter();
    const link = simulatedLink(inner.adapter, {
      chargePointId: "CP",
      log: () => {},
    });
    const first = open(link.adapter);
    first.listen(listener());
    inner.sockets[0]?.listener?.close(1006, false);
    const second = open(link.adapter);
    const after = listener();
    second.listen(after);

    inner.sockets[0]?.listener?.text(heartbeat);

    expect(after.texts).toEqual([]);
  });
  describe("an ended connection (review of #1792)", () => {
    const linkOf = (inner: ReturnType<typeof fakeAdapter>) =>
      simulatedLink(inner.adapter, { chargePointId: "CP", log: () => {} });

    for (const end of ["close", "terminate"] as const) {
      it(`takes no text after ${end} while the simulation is off and the inner close is not reported yet`, () => {
        for (const completes of [false, true]) {
          const inner = fakeAdapter({ completes });
          const socket = open(linkOf(inner).adapter);
          socket.listen(listener());
          if (end === "close") socket.close(1000);
          else socket.terminate?.();
          // The inner socket is still OPEN: its close comes later.
          expect(inner.sockets[0]?.readyState).toBe(1);
          const late = completion();

          expect(() => socket.send(heartbeat)).toThrow(NotTransmittedError);
          socket.sendWithCompletion?.(heartbeat, late.done);

          expect(late.outcomes[0]).toBeInstanceOf(NotTransmittedError);
          expect(inner.sockets[0]?.sent).toEqual([]);
        }
      });
    }

    it("settles a held CALL before a disconnect rule drops the socket, and takes no text after it", () => {
      const inner = fakeAdapter();
      const link = linkOf(inner);
      link.controller.applyConfig({
        enabled: true,
        seed: 1,
        rules: {
          ...latency(100).rules,
          manual: { type: "manual-disconnect", reconnectDelayMs: 750 },
        },
      });
      const socket = open(link.adapter);
      socket.listen(listener());
      const held = completion();
      let settledAtTerminate: unknown[] | undefined;
      const state = inner.sockets[0]!;
      const terminate = socket.terminate;
      expect(terminate).toBeDefined();
      Object.defineProperty(state, "terminated", {
        set: () => void (settledAtTerminate = [...held.outcomes]),
        get: () => settledAtTerminate !== undefined,
      });

      socket.sendWithCompletion?.(heartbeat, held.done);
      link.controller.triggerManualDisconnect("manual");
      const late = completion();
      socket.sendWithCompletion?.(heartbeat, late.done);
      vi.advanceTimersByTime(100);

      expect(settledAtTerminate?.[0]).toBeInstanceOf(NotTransmittedError);
      expect(late.outcomes[0]).toBeInstanceOf(NotTransmittedError);
      expect(state.sent).toEqual([]);
    });

    it("gives a text held for a connection to no connection opened before its close is reported", () => {
      const inner = fakeAdapter();
      const link = linkOf(inner);
      link.controller.applyConfig(latency(100));
      const first = open(link.adapter);
      first.listen(listener());
      const held = completion();
      first.sendWithCompletion?.(heartbeat, held.done);

      const second = open(link.adapter);
      second.listen(listener());
      vi.advanceTimersByTime(100);
      // The first connection's close, reported late.
      inner.sockets[0]?.listener?.close(1006, false);

      expect(held.outcomes).toHaveLength(1);
      expect(held.outcomes[0]).toBeInstanceOf(NotTransmittedError);
      expect(inner.sockets[0]?.sent).toEqual([]);
      expect(inner.sockets[1]?.sent).toEqual([]);
      // The second connection still carries its own texts.
      const next = completion();
      second.sendWithCompletion?.(heartbeat, next.done);
      vi.advanceTimersByTime(100);
      expect(next.outcomes).toEqual([undefined]);
      expect(inner.sockets[1]?.sent).toEqual([heartbeat]);
    });

    it("closes a socket whose open succeeds after dispose, and reports no connection", () => {
      let finish: ((outcome: ClientOutcome) => void) | undefined;
      const close = vi.fn();
      const late: ClientAdapter = {
        open(_url, _protocols, _limits, done) {
          finish = done;
          return () => {};
        },
      };
      const link = simulatedLink(late, { chargePointId: "CP", log: () => {} });
      const outcomes: ClientOutcome[] = [];
      link.adapter.open("ws://csms", ["ocpp1.6"], { maxFrameBytes: 1 }, (o) =>
        outcomes.push(o),
      );
      link.dispose();
      finish?.({
        kind: "open",
        socket: {
          protocol: "ocpp1.6",
          readyState: 1,
          send: () => {},
          close,
          listen: () => {},
        },
      });

      expect(outcomes).toEqual([{ kind: "network" }]);
      expect(close).toHaveBeenCalledTimes(1);
    });
  });

  describe("a NotTransmittedError the inner socket throws (review of #1792)", () => {
    const proven = new NotTransmittedError(
      "the runtime proved it sent nothing",
    );
    const cases = [
      { name: "the simulation off", config: undefined },
      { name: "the simulation on", config: latency(0) },
      { name: "a held text", config: latency(100) },
    ] as const;

    for (const { name, config } of cases) {
      for (const completes of [false, true]) {
        it(`is kept, ${name}, ${completes ? "with" : "without"} inner completion`, () => {
          const inner = fakeAdapter({ completes });
          const link = simulatedLink(inner.adapter, {
            chargePointId: "CP",
            log: () => {},
          });
          if (config !== undefined) link.controller.applyConfig(config);
          const socket = open(link.adapter);
          socket.listen(listener());
          inner.sockets[0]!.refuseWith = proven;
          const sent = completion();

          socket.sendWithCompletion?.(heartbeat, sent.done);
          vi.advanceTimersByTime(100);

          expect(sent.outcomes).toEqual([proven]);
          if (config === undefined) {
            expect(() => socket.send(heartbeat)).toThrow(proven);
          }
        });
      }
    }

    it("is kept from an inner completion as well", () => {
      const inner = fakeAdapter({ completes: true });
      const link = simulatedLink(inner.adapter, {
        chargePointId: "CP",
        log: () => {},
      });
      const socket = open(link.adapter);
      const sent = completion();
      socket.sendWithCompletion?.(heartbeat, sent.done);
      inner.sockets[0]!.writes[0]!(proven);

      expect(sent.outcomes).toEqual([proven]);
    });

    it("leaves any other throw outcome-unknown", () => {
      for (const config of [undefined, latency(100)]) {
        const inner = fakeAdapter({ completes: true });
        const link = simulatedLink(inner.adapter, {
          chargePointId: "CP",
          log: () => {},
        });
        if (config !== undefined) link.controller.applyConfig(config);
        const socket = open(link.adapter);
        inner.sockets[0]!.refuseWith = new Error("the runtime failed");
        const sent = completion();
        socket.sendWithCompletion?.(heartbeat, sent.done);
        vi.advanceTimersByTime(100);

        expect(sent.outcomes).toHaveLength(1);
        expect(sent.outcomes[0]).toBeInstanceOf(Error);
        expect(sent.outcomes[0]).not.toBeInstanceOf(NotTransmittedError);
      }
    });
  });
});
