import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BufferedErrorWebSocket,
  DeferredNodeWebSocket,
} from "../socketWrappers";
import { WS_READY_STATE } from "../readyState";
import { drainMicrotasks } from "../../../../shared/clock";

// The two wrappers openOcppWebSocket returns (socketWrappers.ts). The Node
// `ws` client is replaced by a fake that records what it was asked and lets
// the test emit its events; the behaviour pinned is what the comments in
// socketWrappers.ts state (#288 refused handshakes, connect failures, one
// close per connection, errors buffered until a handler is set).

type Listener = (...args: unknown[]) => void;

class FakeNodeWs {
  static last: FakeNodeWs | null = null;
  readonly listeners = new Map<string, Listener[]>();
  readyState: number = WS_READY_STATE.CONNECTING;
  protocol = "";
  sent: string[] = [];
  closed: Array<[number | undefined, string | undefined]> = [];
  terminated = 0;
  constructor(
    readonly url: string,
    readonly protocols: string[],
    readonly options: Record<string, unknown>,
  ) {
    FakeNodeWs.last = this;
  }
  on(event: string, listener: Listener): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  emit(event: string, ...args: unknown[]): void {
    for (const l of this.listeners.get(event) ?? []) l(...args);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  ping(): void {}
  close(code?: number, reason?: string): void {
    this.closed.push([code, reason]);
  }
  terminate(): void {
    this.terminated++;
  }
}

vi.mock("ws", () => ({ WebSocket: FakeNodeWs, default: FakeNodeWs }));

/** The `ws` module is imported asynchronously: hop the event loop (no timers)
 *  until the wrapper has built its client. */
async function untilConstructed(): Promise<FakeNodeWs> {
  for (let i = 0; i < 100 && FakeNodeWs.last === null; i++) {
    await drainMicrotasks();
  }
  if (FakeNodeWs.last === null) throw new Error("ws client never built");
  return FakeNodeWs.last;
}

async function open(
  tls?: Record<string, unknown>,
  wsOptions?: Record<string, unknown>,
) {
  FakeNodeWs.last = null;
  const errors: Array<Record<string, unknown>> = [];
  const closes: Array<{ code: number; reason: string; wasClean: boolean }> = [];
  const opened: string[] = [];
  const sock = new DeferredNodeWebSocket(
    "ws://csms.test/ocpp/CP1",
    ["ocpp1.6"],
    { Authorization: "Basic x" },
    tls as never,
    {
      onopen: () => opened.push("open"),
      onerror: (e) => errors.push(e as unknown as Record<string, unknown>),
      onclose: (e) =>
        closes.push({ code: e.code, reason: e.reason, wasClean: e.wasClean }),
    },
    wsOptions as never,
  );
  const ws = await untilConstructed();
  return { sock, ws, errors, closes, opened };
}

beforeEach(() => {
  FakeNodeWs.last = null;
});

describe("DeferredNodeWebSocket", () => {
  it("passes URL, subprotocols, headers and the TLS / ws options it is given (#611)", async () => {
    const { ws } = await open(
      { ca: "CA", rejectUnauthorized: false, serverName: "csms" },
      { perMessageDeflate: false, maxPayloadBytes: 1024 },
    );
    expect(ws.url).toBe("ws://csms.test/ocpp/CP1");
    expect(ws.protocols).toEqual(["ocpp1.6"]);
    expect(ws.options).toEqual({
      headers: { Authorization: "Basic x" },
      ca: "CA",
      rejectUnauthorized: false,
      servername: "csms",
      perMessageDeflate: false,
      maxPayload: 1024,
    });
  });

  // #288: a non-101 answer is reported with its status (and a redirect's
  // Location), the socket is terminated, and exactly one close (1002)
  // reaches the consumer; ws's follow-up error about the teardown is
  // swallowed.
  it("a refused handshake reports the HTTP status and closes once with 1002", async () => {
    const { sock, ws, errors, closes } = await open();
    ws.emit(
      "unexpected-response",
      {},
      { statusCode: 302, headers: { location: "wss://elsewhere/ocpp" } },
    );
    expect(errors).toEqual([
      expect.objectContaining({
        message: "Unexpected server response: 302",
        httpStatus: 302,
        httpLocation: "wss://elsewhere/ocpp",
      }),
    ]);
    expect(ws.terminated).toBe(1);
    ws.emit("error", new Error("closed before the connection was established"));
    ws.emit("close", 1006, "");
    expect(errors).toHaveLength(1);
    expect(closes).toEqual([
      {
        code: 1002,
        reason: "Unexpected server response: 302",
        wasClean: false,
      },
    ]);
    expect(sock.readyState).toBe(WS_READY_STATE.CONNECTING); // reads through to ws
  });

  // A failed connect or DNS lookup closes 1006 with no reason in ws; the
  // wrapper gives it the reason Bun's client gives ("Failed to connect: ...").
  it.each(["connect", "getaddrinfo"])(
    "a %s failure becomes the close reason",
    async (syscall) => {
      const { ws, errors, closes } = await open();
      const err = Object.assign(new Error("ECONNREFUSED 127.0.0.1:9"), {
        syscall,
      });
      ws.emit("error", err);
      ws.emit("close", 1006, Buffer.from(""));
      expect(errors).toHaveLength(1);
      expect(closes).toEqual([
        {
          code: 1006,
          reason: "Failed to connect: ECONNREFUSED 127.0.0.1:9",
          wasClean: false,
        },
      ]);
    },
  );

  it("decodes a binary close reason and calls only code 1000 clean", async () => {
    const a = await open();
    a.ws.emit("close", 1000, new TextEncoder().encode("bye"));
    expect(a.closes).toEqual([{ code: 1000, reason: "bye", wasClean: true }]);
    const b = await open();
    b.ws.emit("close", 1001, "going away");
    expect(b.closes).toEqual([
      { code: 1001, reason: "going away", wasClean: false },
    ]);
  });

  it("a close requested before the ws client exists is applied once it does", async () => {
    const errors: unknown[] = [];
    const sock = new DeferredNodeWebSocket(
      "ws://csms.test/ocpp/CP1",
      [],
      {},
      undefined,
      {
        onerror: (e) => errors.push(e),
      },
    );
    sock.close(4000, "early");
    expect(sock.readyState).toBe(WS_READY_STATE.CLOSING);
    expect((await untilConstructed()).closed).toEqual([[4000, "early"]]);
    expect(errors).toEqual([]);
  });

  it("forwards open, messages and sends once connected", async () => {
    const received: unknown[] = [];
    const { sock, ws, opened } = await open();
    sock.onmessage = (e) => received.push(e.data);
    ws.emit("open");
    ws.emit("message", '[3,"1",{}]');
    sock.send('[2,"2","Heartbeat",{}]');
    expect(opened).toEqual(["open"]);
    expect(received).toEqual(['[3,"1",{}]']);
    expect(ws.sent).toEqual(['[2,"2","Heartbeat",{}]']);
  });
});

describe("BufferedErrorWebSocket", () => {
  // An error that fires before the consumer has set onerror is kept and
  // delivered when it does, in order, once.
  it("buffers errors until onerror is set, then delivers them once", () => {
    const target = new EventTarget() as unknown as WebSocket;
    const sock = new BufferedErrorWebSocket(target);
    const first = new Event("error");
    const second = new Event("error");
    target.dispatchEvent(first);
    target.dispatchEvent(second);
    const seen: Event[] = [];
    sock.onerror = (e) => seen.push(e);
    expect(seen).toEqual([first, second]);
    sock.onerror = (e) => seen.push(e);
    expect(seen).toHaveLength(2);
    const third = new Event("error");
    target.dispatchEvent(third);
    expect(seen).toEqual([first, second, third]);
  });

  it("forwards open, message and close to the handlers it was built with", () => {
    const target = new EventTarget() as unknown as WebSocket;
    const seen: string[] = [];
    new BufferedErrorWebSocket(target, {
      onopen: (e) => seen.push(e.type),
      onmessage: (e) => seen.push(e.type),
      onclose: (e) => seen.push(e.type),
    });
    for (const type of ["open", "message", "close"]) {
      target.dispatchEvent(new Event(type));
    }
    expect(seen).toEqual(["open", "message", "close"]);
  });

  it("ping is a no-op on a client without ping (the DOM WebSocket)", () => {
    const target = new EventTarget() as unknown as WebSocket;
    expect(() => new BufferedErrorWebSocket(target).ping()).not.toThrow();
  });
});
