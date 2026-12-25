import type { RpcLink } from "./memoryLink";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/** What a client asked for when it opened a `LinkWebSocket`. */
export interface LinkWebSocketRequest {
  readonly url: string;
  readonly protocols: readonly string[];
}

/**
 * The peer's answer to a connection: the link end the client talks to and
 * the subprotocol it selected (default: the first one offered), or `null`
 * to refuse the connection (the client sees `error`, then `close` 1006).
 */
export type LinkWebSocketAccept = (
  request: LinkWebSocketRequest,
) => { readonly link: RpcLink; readonly protocol?: string } | null;

/** The constructor shape `memoryWebSocketConstructor` returns: called like
 *  the DOM client (`new C(url, protocols)`) or like Bun's
 *  (`new C(url, { protocols, headers, ... })`); options besides `protocols`
 *  are ignored. */
export type LinkWebSocketConstructor = new (
  url: string | URL,
  protocolsOrOptions?: string | string[] | { protocols?: string | string[] },
) => WebSocket;

function protocolList(
  arg: string | string[] | { protocols?: string | string[] } | undefined,
): string[] {
  const value =
    typeof arg === "object" && !Array.isArray(arg) ? arg.protocols : arg;
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : [...value];
}

/** A `close` event; plain `Event` plus the fields where the runtime has no
 *  `CloseEvent` (Node before 23). */
function closeEvent(code: number, reason: string): Event {
  const wasClean = code !== 1006;
  if (typeof CloseEvent === "function")
    return new CloseEvent("close", { code, reason, wasClean });
  return Object.assign(new Event("close"), { code, reason, wasClean });
}

/**
 * A client `WebSocket` over an `RpcLink`, for code that opens its connection
 * with the WebSocket API. The connection opens in a promise job after the
 * constructor; frames and the close arrive as the link delivers them.
 */
export class LinkWebSocket extends EventTarget {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;
  readonly url: string;
  readonly bufferedAmount = 0;
  readonly extensions = "";
  binaryType: "blob" | "arraybuffer" = "blob";
  readyState: number = CONNECTING;
  protocol = "";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  private link: RpcLink | null = null;

  constructor(
    url: string | URL,
    protocols: readonly string[],
    accept: LinkWebSocketAccept,
  ) {
    super();
    this.url = String(url);
    const answer = accept({ url: this.url, protocols });
    queueMicrotask(() => {
      if (this.readyState !== CONNECTING) {
        // Closed before it opened: the peer's end goes too.
        answer?.link.close(1000, "closed before open");
        return;
      }
      if (answer === null) {
        this.emit(new Event("error"));
        this.finish(1006, "connection refused");
        return;
      }
      this.link = answer.link;
      this.protocol = answer.protocol ?? protocols[0] ?? "";
      answer.link.onMessage((data) => {
        if (this.readyState === OPEN || this.readyState === CLOSING)
          this.emit(new MessageEvent("message", { data }));
      });
      answer.link.onError(() => this.emit(new Event("error")));
      answer.link.onClose(({ code, reason }) => this.finish(code, reason));
      this.readyState = OPEN;
      this.emit(new Event("open"));
    });
  }

  send(data: string): void {
    if (this.readyState !== OPEN || this.link === null)
      throw new Error("WebSocket is not open");
    this.link.send(data);
  }

  /** Bun's client has `ping`; over a memory link there is nothing to ping. */
  ping(): void {}

  close(code = 1000, reason = ""): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    if (this.link === null) {
      this.finish(code, reason);
      return;
    }
    this.readyState = CLOSING;
    this.link.close(code, reason);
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

/**
 * A WebSocket constructor whose every connection is a `LinkWebSocket` the
 * `accept` function answers: hand it to code that takes a WebSocket
 * constructor, or install it in place of the global one for a test.
 */
export function memoryWebSocketConstructor(
  accept: LinkWebSocketAccept,
): LinkWebSocketConstructor {
  const ctor = class extends LinkWebSocket {
    constructor(
      url: string | URL,
      protocolsOrOptions?:
        string | string[] | { protocols?: string | string[] },
    ) {
      super(url, protocolList(protocolsOrOptions), accept);
    }
  };
  return ctor as unknown as LinkWebSocketConstructor;
}
