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
function fakeAdapter() {
  const sockets: Array<{
    sent: string[];
    readyState: number;
    listener?: SocketListener;
    terminated: boolean;
    closed?: { code: number; reason?: string };
    refuse: boolean;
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
      };
      sockets.push(state);
      const socket: ClientSocket = {
        protocol: "ocpp1.6",
        get readyState() {
          return state.readyState;
        },
        send(text) {
          if (state.refuse) throw new Error("refused by the runtime");
          state.sent.push(text);
        },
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
});
