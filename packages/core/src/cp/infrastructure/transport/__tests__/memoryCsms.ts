// A socket-free CSMS for transport tests (#1086): an ocpp-ts CSMS session on
// an SDK memory link (`acceptMemory`), reached through the transport's
// WebSocket constructor seam (`setOcppWebSocketConstructor`), so a real
// ChargePoint talks to it with no Bun.serve and no loopback port. The SDK
// owns the CSMS side: correlation, validation and the answer to an action
// that has no handler. This file only records frames and adapts the station
// end of the link to the WebSocket API the transport opens.
import {
  createCsms,
  decodeFrame,
  defineOffer,
  onCall,
  onEvent,
  type NegotiatedSession,
  type Transport,
} from "@open-ocpp-stack/ocpp-ts";
import { noReply, sendRaw } from "@open-ocpp-stack/ocpp-ts/rpc/testing";
import {
  acceptMemory,
  createMemoryLink,
} from "@open-ocpp-stack/ocpp-ts/transports/memory";
import { schemas as v16 } from "@open-ocpp-stack/ocpp-ts/validation/v16";
import { schemas as v201 } from "@open-ocpp-stack/ocpp-ts/validation/v201";
import { schemas as v21 } from "@open-ocpp-stack/ocpp-ts/validation/v21";
import { setOcppWebSocketConstructor } from "../wsUrlWithBasic";
import type { OcppFrame } from "./mockCsms";

export type MemoryCsmsVersion = "1.6" | "2.0.1" | "2.1";

/** A CALL the station sent: its id, action and payload. */
export interface MemoryCsmsMessage {
  readonly messageId: string;
  readonly action: string;
  readonly payload: unknown;
}

/** A frame as the tests match it, read off the SDK's decoding. */
export type MemoryCsmsFrameView =
  | { readonly kind: "invalid" }
  | {
      readonly kind: "call" | "send";
      readonly messageId: string;
      readonly action: string;
      readonly payload: unknown;
    }
  | {
      readonly kind: "callResult";
      readonly messageId: string;
      readonly payload: unknown;
    }
  | {
      readonly kind: "callError" | "callResultError";
      readonly messageId: string;
      readonly errorCode: string;
    };

/** One frame on the link. */
export interface MemoryCsmsFrame {
  /** `in`: from the station; `out`: written by the CSMS. */
  readonly direction: "in" | "out";
  readonly raw: string;
  readonly frame: MemoryCsmsFrameView;
}

export interface MemoryCsmsOptions {
  readonly version: MemoryCsmsVersion;
  /** CALLRESULT payloads by action, checked by the SDK like any answer. */
  readonly answers?: Readonly<Record<string, object>>;
}

/** The CSMS side of one connection. */
export interface MemoryCsmsConnection {
  /** The identity `session-opened` reported for this connection. */
  readonly openedIdentity: string | undefined;
  /** `context.connection.identity` of every CALL a handler took, in order. */
  readonly handlerIdentities: readonly string[];
  /** Every frame in both directions, in order. */
  readonly frames: readonly MemoryCsmsFrame[];
  /** Leave CALLs of `action` unanswered: the station's timeout decides. */
  noAnswer(action: string): void;
  /** Write one text frame as given, valid or not. */
  sendRaw(raw: string): void;
  /** The next CALL of `action` no earlier wait returned. No timeout. */
  waitForCall(action: string): Promise<MemoryCsmsMessage>;
  /** The first frame, recorded or to come, that `match` accepts. */
  waitForFrame(
    match: (frame: MemoryCsmsFrame) => boolean,
  ): Promise<MemoryCsmsFrame>;
}

export interface MemoryCsms {
  /** Where a station should connect; its identity is the last path segment. */
  readonly url: string;
  /** The CSMS side of the first connection, once the station opened it. */
  readonly connected: Promise<MemoryCsmsConnection>;
  /** Put the platform WebSocket back. */
  stop(): void;
}

const URL_BASE = "ws://memory-csms.test/";

const OFFERS = {
  "1.6": defineOffer({ version: "1.6", binding: "json", schemas: v16 }),
  "2.0.1": defineOffer({ version: "2.0.1", binding: "json", schemas: v201 }),
  "2.1": defineOffer({ version: "2.1", binding: "json", schemas: v21 }),
} as const;

const SUBPROTOCOL: Record<MemoryCsmsVersion, string> = {
  "1.6": "ocpp1.6",
  "2.0.1": "ocpp2.0.1",
  "2.1": "ocpp2.1",
};

// The SDK types handlers per action of a narrowed session; a test CSMS is
// driven by action names from the test, so it holds the session loosely.
type LooseSession = NegotiatedSession;
const looseOnCall = onCall as unknown as (
  session: LooseSession,
  action: string,
  handler: (
    request: unknown,
    context: { readonly connection: { readonly identity: string } },
  ) => unknown,
) => () => void;

function view(raw: string, version: MemoryCsmsVersion): MemoryCsmsFrameView {
  const decoded = decodeFrame(raw, { version });
  if (!decoded.ok) return { kind: "invalid" };
  const frame = decoded.frame;
  switch (frame[0]) {
    case 2:
      return typeof frame[2] === "string"
        ? {
            kind: "call",
            messageId: frame[1],
            action: frame[2],
            payload: frame[3],
          }
        : { kind: "invalid" };
    case 3:
      return { kind: "callResult", messageId: frame[1], payload: frame[2] };
    case 4:
      return { kind: "callError", messageId: frame[1], errorCode: frame[2] };
    case 5:
      return {
        kind: "callResultError",
        messageId: frame[1],
        errorCode: frame[2],
      };
    case 6:
      return {
        kind: "send",
        messageId: frame[1],
        action: frame[2],
        payload: frame[3],
      };
  }
}

/** The station identity in a connection URL, as the transport encoded it. */
function identityOf(url: string): string {
  const path = new URL(url).pathname;
  return decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
}

/**
 * The CSMS side of one link: an SDK session plus the frames it saw, and the
 * link's station end. `startMemoryCsms` opens one per station connection;
 * a test may open one directly to write the station's frames itself.
 */
export function openCsms(
  url: string,
  options: MemoryCsmsOptions,
): { station: Transport; csms: MemoryCsmsConnection } {
  const frames: MemoryCsmsFrame[] = [];
  const waiters: {
    match: (f: MemoryCsmsFrame) => boolean;
    resolve: (f: MemoryCsmsFrame) => void;
  }[] = [];
  const link = createMemoryLink({
    intercept: ({ from, raw }) => {
      const entry: MemoryCsmsFrame = {
        direction: from === "station" ? "in" : "out",
        raw,
        frame: view(raw, options.version),
      };
      frames.push(entry);
      for (const w of [...waiters]) {
        if (!w.match(entry)) continue;
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(entry);
      }
      return { kind: "deliver" };
    },
  });
  const endpoint = createCsms({ offers: [OFFERS[options.version]] });
  let openedIdentity: string | undefined;
  onEvent(endpoint, "session-opened", (event) => {
    openedIdentity = event.identity;
  });
  const accepted = acceptMemory(endpoint, link, {
    version: options.version,
    identity: identityOf(url),
  });
  if (!accepted.ok) throw new Error(`acceptMemory: ${accepted.error.kind}`);
  const session = accepted.value as unknown as LooseSession;
  const handlerIdentities: string[] = [];
  const answer = (action: string, reply: () => unknown) =>
    looseOnCall(session, action, (_request, context) => {
      handlerIdentities.push(context.connection.identity);
      return reply();
    });
  for (const [action, payload] of Object.entries(options.answers ?? {}))
    answer(action, () => payload);

  const waitForFrame = (match: (f: MemoryCsmsFrame) => boolean) => {
    const existing = frames.find(match);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise<MemoryCsmsFrame>((resolve) =>
      waiters.push({ match, resolve }),
    );
  };
  const consumed = new Map<string, number>();
  const csms: MemoryCsmsConnection = {
    get openedIdentity() {
      return openedIdentity;
    },
    handlerIdentities,
    frames,
    noAnswer: (action) => void answer(action, noReply),
    sendRaw: (raw) => void sendRaw(session as never, raw),
    waitForCall: async (action) => {
      // The wait owns occurrence `index` of `action`: the CALL recorded at
      // that position among the station's CALLs of that action, now or once
      // it arrives. A pure predicate, so how often it is evaluated cannot
      // move the position.
      const index = consumed.get(action) ?? 0;
      consumed.set(action, index + 1);
      const isCall = (f: MemoryCsmsFrame) =>
        f.direction === "in" &&
        f.frame.kind === "call" &&
        f.frame.action === action;
      const { frame } = await waitForFrame(
        (f) => isCall(f) && frames.filter(isCall).indexOf(f) === index,
      );
      if (frame.kind !== "call") throw new Error("unreachable");
      return {
        messageId: frame.messageId,
        action: frame.action,
        payload: frame.payload,
      };
    },
    waitForFrame,
  };
  return { station: link.station, csms };
}

/**
 * Install a memory CSMS for the next station connection. Call `stop()` in
 * the test's `finally`.
 */
export function startMemoryCsms(options: MemoryCsmsOptions): MemoryCsms {
  let resolve!: (csms: MemoryCsmsConnection) => void;
  const connected = new Promise<MemoryCsmsConnection>((r) => (resolve = r));
  const protocol = SUBPROTOCOL[options.version];
  setOcppWebSocketConstructor(
    class extends TransportWebSocket {
      constructor(url: string | URL) {
        const { station, csms } = openCsms(String(url), options);
        super(String(url), protocol, station);
        resolve(csms);
      }
    } as never,
  );
  return {
    url: URL_BASE,
    connected,
    stop: () => setOcppWebSocketConstructor(null),
  };
}

/** The frames the station sent that parse as JSON, as arrays: the shape
 *  `normalizeTranscript` and the golden snapshots take. */
export function receivedFrames(csms: MemoryCsmsConnection): OcppFrame[] {
  const out: OcppFrame[] = [];
  for (const { direction, raw } of csms.frames) {
    if (direction !== "in") continue;
    try {
      out.push(JSON.parse(raw) as OcppFrame);
    } catch {
      // A raw frame that is not JSON is not part of the transcript.
    }
  }
  return out;
}

/** A recorded frame as the array it encodes. */
export function frameArray(frame: MemoryCsmsFrame): OcppFrame {
  return JSON.parse(frame.raw) as OcppFrame;
}

/** Wait until the CSMS has answered the station CALL `messageId`. */
export function answered(
  csms: MemoryCsmsConnection,
  messageId: string,
): Promise<unknown> {
  return csms.waitForFrame(
    (f) =>
      f.direction === "out" &&
      (f.frame.kind === "callResult" || f.frame.kind === "callError") &&
      f.frame.messageId === messageId,
  );
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** A `close` event, with its fields where the runtime has no `CloseEvent`. */
function closeEvent(code: number, reason: string): Event {
  const wasClean = code !== 1006;
  if (typeof CloseEvent === "function")
    return new CloseEvent("close", { code, reason, wasClean });
  return Object.assign(new Event("close"), { code, reason, wasClean });
}

/**
 * The station end of an SDK memory link behind the WebSocket API the
 * transport opens: it opens in a microtask, delivers what the link delivers,
 * and closes with the station's own code when the station closed it, 1006
 * otherwise (the link carries no close code).
 */
class TransportWebSocket extends EventTarget {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;
  readonly bufferedAmount = 0;
  readonly extensions = "";
  binaryType: "blob" | "arraybuffer" = "blob";
  readyState: number = CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private closing = { code: 1006, reason: "" };

  constructor(
    readonly url: string,
    readonly protocol: string,
    private readonly transport: Transport,
  ) {
    super();
    transport.subscribe({
      message: (data) => {
        if (this.readyState === OPEN)
          this.emit(new MessageEvent("message", { data }));
      },
      closed: () => this.finish(this.closing.code, this.closing.reason),
    });
    queueMicrotask(() => {
      if (this.readyState !== CONNECTING) return;
      this.readyState = OPEN;
      this.emit(new Event("open"));
    });
  }

  send(data: string): void {
    if (this.readyState !== OPEN) throw new Error("WebSocket is not open");
    void this.transport.write(data).catch(() => this.emit(new Event("error")));
  }

  /** Bun's client has `ping`; over a memory link there is nothing to ping. */
  ping(): void {}

  close(code = 1000, reason = ""): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    this.closing = { code, reason };
    this.readyState = CLOSING;
    this.transport.close();
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.emit(closeEvent(code, reason));
  }

  private emit(event: Event): void {
    const handler = (this as unknown as Record<string, unknown>)[
      `on${event.type}`
    ];
    if (typeof handler === "function")
      (handler as (e: Event) => void).call(this, event);
    this.dispatchEvent(event);
  }
}
