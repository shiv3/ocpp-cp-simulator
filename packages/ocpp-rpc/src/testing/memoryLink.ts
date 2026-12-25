import type { RpcClock } from "../platformClock";
import { RpcEndpoint, type RpcEndpointOptions } from "../RpcEndpoint";

/** How a link closed: a WebSocket close code and reason. */
export interface RpcLinkCloseEvent {
  readonly code: number;
  readonly reason: string;
}

/**
 * One end of a text-frame connection: what an `RpcEndpoint` needs from a
 * socket. `send` throws once the end is closing or closed. Each `on*` returns
 * the function that removes the listener.
 */
export interface RpcLink {
  readonly isOpen: boolean;
  send(frame: string): void;
  onMessage(listener: (frame: string) => void): () => void;
  onClose(listener: (event: RpcLinkCloseEvent) => void): () => void;
  onError(listener: (error: Error) => void): () => void;
  close(code?: number, reason?: string): void;
}

/** The two ends of a memory link. */
export type MemoryLinkSide = "station" | "csms";

export interface MemoryLinkOptions {
  /**
   * `microtask` (default): a frame is delivered in a promise job after the
   * `send` that wrote it, never synchronously. `manual`: frames wait until
   * `flush()` or `deliverNext()`; nothing moves on its own.
   */
  readonly delivery?: "microtask" | "manual";
  /**
   * Hold each frame this long before it may be delivered, on `clock`. Order
   * is kept per direction: a frame never overtakes an earlier one, so a short
   * latency after a long one waits for it. Ignored in `manual` delivery.
   */
  readonly latencyMs?:
    number | ((frame: string, from: MemoryLinkSide) => number);
  /** The clock latency runs on; required when `latencyMs` is set. */
  readonly clock?: RpcClock;
}

/** `send` on an end that is closing or closed. */
export class MemoryLinkClosedError extends Error {
  constructor(side: MemoryLinkSide) {
    super(`memory link: the ${side} end is closed`);
    this.name = "MemoryLinkClosedError";
  }
}

/** The WebSocket code an end sees when the link fails (RFC 6455 §7.4.1). */
export const ABNORMAL_CLOSURE = 1006;

type Entry =
  | { readonly kind: "frame"; readonly frame: string; ready: boolean }
  | {
      readonly kind: "close";
      readonly event: RpcLinkCloseEvent;
      ready: boolean;
    };

type EndState = "open" | "closing" | "closed";

/** One end of a `MemoryLink`, with fault injection on what it sends. */
export class MemoryLinkEnd implements RpcLink {
  /** @internal */ state: EndState = "open";
  /** @internal */ readonly messageListeners = new Set<
    (frame: string) => void
  >();
  /** @internal */ readonly closeListeners = new Set<
    (event: RpcLinkCloseEvent) => void
  >();
  /** @internal */ readonly errorListeners = new Set<(error: Error) => void>();
  private dropCount = 0;
  private readonly sendFailures: Error[] = [];

  constructor(
    readonly side: MemoryLinkSide,
    private readonly link: MemoryLink,
  ) {}

  get isOpen(): boolean {
    return this.state === "open";
  }

  send(frame: string): void {
    if (this.state !== "open") throw new MemoryLinkClosedError(this.side);
    const failure = this.sendFailures.shift();
    if (failure !== undefined) throw failure;
    if (this.dropCount > 0) {
      this.dropCount--;
      this.link.dropped.push({ from: this.side, frame });
      return;
    }
    this.link.enqueueFrame(this.side, frame);
  }

  onMessage(listener: (frame: string) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onClose(listener: (event: RpcLinkCloseEvent) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /** Close the link from this end; see `MemoryLink` for the order. */
  close(code = 1000, reason = ""): void {
    this.link.closeFrom({ code, reason });
  }

  /** Lose the next `count` frames this end sends: `send` succeeds, the peer
   *  never sees them (they are listed in `link.dropped`). */
  dropNext(count = 1): void {
    this.dropCount += count;
  }

  /** Make the next `send` throw `error`; the frame goes nowhere. Calls
   *  queue up: two calls fail the next two sends. */
  failNextSend(
    error: Error = new Error("memory link: injected send failure"),
  ): void {
    this.sendFailures.push(error);
  }
}

/**
 * An in-memory duplex text link between a station end and a CSMS end, for
 * socket-free tests. No platform timers: delivery is a promise job, a manual
 * step, or a timer on the clock you supply.
 *
 * - Frames are delivered in send order per direction.
 * - `close()` on either end stops both ends sending at once; frames already
 *   queued in either direction are still delivered, then each end's
 *   `onClose` fires once with the closer's code and reason.
 * - `fail(error)` drops everything queued, calls `onError` on both ends, then
 *   `onClose` with code 1006: an abnormal end, as a broken socket would.
 */
export class MemoryLink {
  readonly station: MemoryLinkEnd;
  readonly csms: MemoryLinkEnd;
  /** Frames lost to `dropNext`, in order. */
  readonly dropped: Array<{
    readonly from: MemoryLinkSide;
    readonly frame: string;
  }> = [];
  private readonly queues: Record<MemoryLinkSide, Entry[]> = {
    station: [],
    csms: [],
  };
  private readonly draining: Record<MemoryLinkSide, boolean> = {
    station: false,
    csms: false,
  };
  private readonly timers = new Set<unknown>();
  private readonly delivery: "microtask" | "manual";

  constructor(private readonly options: MemoryLinkOptions = {}) {
    this.delivery = options.delivery ?? "microtask";
    if (options.latencyMs !== undefined && options.clock === undefined)
      throw new Error("memory link: latencyMs needs a clock");
    this.station = new MemoryLinkEnd("station", this);
    this.csms = new MemoryLinkEnd("csms", this);
  }

  /** Frames and close events waiting in the direction from `from`. */
  queued(from: MemoryLinkSide): number {
    return this.queues[from].length;
  }

  /** Deliver everything queued in both directions, including what the
   *  listeners send meanwhile, until both directions are empty. */
  flush(maxSteps = 10_000): void {
    for (let step = 0; step < maxSteps; step++) {
      if (!this.deliverNext("station") && !this.deliverNext("csms")) return;
    }
    throw new Error(`memory link: still busy after ${maxSteps} deliveries`);
  }

  /** Deliver the oldest frame (or close event) sent from `from`, ready or
   *  not. Returns false when nothing was queued. */
  deliverNext(from: MemoryLinkSide): boolean {
    const entry = this.queues[from].shift();
    if (entry === undefined) return false;
    this.deliver(from, entry);
    return true;
  }

  /** Break the link: see the class comment. */
  fail(error: Error): void {
    for (const timer of this.timers) this.options.clock?.clearTimeout(timer);
    this.timers.clear();
    this.queues.station.length = 0;
    this.queues.csms.length = 0;
    const event = { code: ABNORMAL_CLOSURE, reason: error.message };
    const ends = [this.station, this.csms].filter((e) => e.state !== "closed");
    for (const end of ends) end.state = "closed";
    for (const end of ends)
      for (const listener of [...end.errorListeners]) listener(error);
    for (const end of ends)
      for (const listener of [...end.closeListeners]) listener(event);
  }

  /** @internal */
  enqueueFrame(from: MemoryLinkSide, frame: string): void {
    this.enqueue(from, { kind: "frame", frame, ready: false }, frame);
  }

  /** @internal */
  closeFrom(event: RpcLinkCloseEvent): void {
    if (this.station.state !== "open" || this.csms.state !== "open") return;
    this.station.state = "closing";
    this.csms.state = "closing";
    // A close event behind the frames queued toward each end.
    this.enqueue("station", { kind: "close", event, ready: false }, null);
    this.enqueue("csms", { kind: "close", event, ready: false }, null);
  }

  private enqueue(
    from: MemoryLinkSide,
    entry: Entry,
    frame: string | null,
  ): void {
    this.queues[from].push(entry);
    if (this.delivery === "manual") return;
    const release = () => {
      entry.ready = true;
      this.drain(from);
    };
    const latency = frame === null ? 0 : this.latencyOf(frame, from);
    if (latency > 0) {
      const clock = this.options.clock as RpcClock;
      const handle = clock.setTimeout(() => {
        this.timers.delete(handle);
        release();
      }, latency);
      this.timers.add(handle);
    } else {
      queueMicrotask(release);
    }
  }

  private latencyOf(frame: string, from: MemoryLinkSide): number {
    const { latencyMs } = this.options;
    const ms =
      typeof latencyMs === "function" ? latencyMs(frame, from) : latencyMs;
    return ms !== undefined && Number.isFinite(ms) && ms > 0 ? ms : 0;
  }

  /** Deliver the ready head of one direction, in order. */
  private drain(from: MemoryLinkSide): void {
    if (this.draining[from]) return;
    this.draining[from] = true;
    try {
      const queue = this.queues[from];
      while (queue.length > 0 && queue[0].ready) {
        this.deliver(from, queue.shift() as Entry);
      }
    } finally {
      this.draining[from] = false;
    }
  }

  private deliver(from: MemoryLinkSide, entry: Entry): void {
    const target = from === "station" ? this.csms : this.station;
    if (target.state === "closed") return;
    if (entry.kind === "frame") {
      for (const listener of [...target.messageListeners])
        listener(entry.frame);
      return;
    }
    target.state = "closed";
    for (const listener of [...target.closeListeners]) listener(entry.event);
  }
}

/** A new memory link; shorthand for `new MemoryLink(options)`. */
export function createMemoryLink(options?: MemoryLinkOptions): MemoryLink {
  return new MemoryLink(options);
}

/**
 * An `RpcEndpoint` on one end of a link: its `send` writes to the link, every
 * frame the link delivers goes to `receive`, and a close of the link closes
 * the endpoint (pending calls reject with `RpcClosedError`).
 */
export function createLinkedEndpoint(
  link: RpcLink,
  options: Omit<RpcEndpointOptions, "send">,
): RpcEndpoint {
  const endpoint = new RpcEndpoint({ ...options, send: (f) => link.send(f) });
  link.onMessage((frame) => endpoint.receive(frame));
  link.onClose(({ code, reason }) =>
    endpoint.close(`link closed (${code}${reason ? ` ${reason}` : ""})`),
  );
  return endpoint;
}
