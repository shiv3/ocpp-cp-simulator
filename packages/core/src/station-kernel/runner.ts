import type {
  Json,
  ProtocolAdapter,
  WireCall,
  WireItem,
  WireRequest,
} from "./adapter";
import type { Command, KernelEvent } from "./commands";
import { migrateStationDocument, type StationDocument } from "./document";
import { step } from "./kernel";

/**
 * The effect side of one station: the only stateful object of the prototype.
 * It owns nothing the snapshot does not hold: the document, the adapter's
 * state and the outbox (our CALLs and our answers to the CSMS, not yet sent,
 * in order). A CALL is sent only when the one before it was answered, and an
 * answer keeps its place in that order, so wire order is the order the events
 * came about.
 *
 * A real runtime does the same per station around one shared scheduler; this
 * one is synchronous and drives a `Link` function, which is all a test needs.
 */

export const STATION_SNAPSHOT_SCHEMA = 1;

/** Everything needed to continue a station elsewhere, as one JSON value. */
export interface StationSnapshot {
  readonly schema: typeof STATION_SNAPSHOT_SCHEMA;
  readonly station: StationDocument;
  readonly protocol: { readonly version: string; readonly state: Json };
  readonly outbox: {
    readonly nextMessageId: number;
    readonly nextSessionId: number;
    readonly queue: readonly WireItem[];
  };
}

export interface Link {
  /** Sends one CALL; the answer's payload, or `undefined` while there is no
   *  link. */
  call(
    messageId: string,
    call: WireCall,
  ): { readonly result: Json } | undefined;
  /** Sends one CALLRESULT; `false` while there is no link. */
  answer(messageId: string, payload: Json): boolean;
}

/** The id of the n-th session a station opened on a CSMS request. */
export const remoteSessionId = (n: number): string =>
  `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;

export interface Frame {
  readonly dir: "CP>" | "CSMS>";
  readonly kind: "call" | "result";
  readonly id: string;
  readonly action?: string;
  readonly payload: Json;
}

export class StationRunner<S extends Json = Json> {
  private doc: StationDocument;
  private protocolState: S;
  private queue: WireItem[];
  private nextMessageId: number;
  private nextSessionId: number;
  private pumping = false;
  /** Every kernel event so far: the stream a control plane would publish. */
  readonly events: KernelEvent[] = [];
  readonly frames: Frame[] = [];

  constructor(
    private readonly adapter: ProtocolAdapter<S>,
    private readonly link: Link,
    /** The instant a CSMS answer is stamped with (its arrival). */
    private readonly now: () => number,
    start: StationDocument | StationSnapshot,
  ) {
    if ("station" in start) {
      if (start.protocol.version !== adapter.version) {
        throw new RangeError(
          `snapshot is for OCPP ${start.protocol.version}, not ${adapter.version}`,
        );
      }
      this.doc = migrateStationDocument(start.station);
      this.protocolState = start.protocol.state as S;
      this.queue = [...start.outbox.queue];
      this.nextMessageId = start.outbox.nextMessageId;
      this.nextSessionId = start.outbox.nextSessionId;
    } else {
      this.doc = start;
      this.protocolState = adapter.init(start);
      this.queue = [];
      this.nextMessageId = 1;
      this.nextSessionId = 1;
    }
  }

  get document(): StationDocument {
    return this.doc;
  }

  snapshot(): StationSnapshot {
    return {
      schema: STATION_SNAPSHOT_SCHEMA,
      station: this.doc,
      protocol: { version: this.adapter.version, state: this.protocolState },
      outbox: {
        nextMessageId: this.nextMessageId,
        nextSessionId: this.nextSessionId,
        queue: [...this.queue],
      },
    };
  }

  /** One command in, and everything that follows from it until the outbox is
   *  empty or the link is down. */
  dispatch(command: Command): void {
    const result = step(this.doc, command);
    this.doc = result.doc;
    for (const event of result.events) {
      this.events.push(event);
      const encoded = this.adapter.encode(this.protocolState, event);
      this.protocolState = encoded.state;
      this.queue.push(...encoded.calls, ...(encoded.answers ?? []));
    }
    this.pump();
  }

  /** A CALL of the CSMS arrived. Its answer takes its place in the outbox. */
  receive(request: WireRequest): void {
    this.frames.push({
      dir: "CSMS>",
      kind: "call",
      id: request.id,
      action: request.action,
      payload: request.payload,
    });
    const decoded = this.adapter.decodeCall(
      this.protocolState,
      request,
      this.now(),
      remoteSessionId(this.nextSessionId),
    );
    if (decoded.commands.length === 0) {
      throw new RangeError(`${request.action} is not in the prototype`);
    }
    this.nextSessionId += 1;
    this.protocolState = decoded.state;
    for (const command of decoded.commands) this.dispatch(command);
  }

  /** Send what waits in the outbox (after a reconnect or a restore). */
  pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        const call = this.queue[0];
        if ("answerTo" in call) {
          if (!this.link.answer(call.answerTo, call.payload)) return;
          this.queue.shift();
          this.frames.push({
            dir: "CP>",
            kind: "result",
            id: call.answerTo,
            payload: call.payload,
          });
          this.dispatch({
            type: "AnswerDelivered",
            at: this.now(),
            requestId: call.answerTo,
          });
          continue;
        }
        const id = `m-${this.nextMessageId}`;
        const reply = this.link.call(id, call);
        if (!reply) return;
        this.queue.shift();
        this.nextMessageId += 1;
        this.frames.push(
          {
            dir: "CP>",
            kind: "call",
            id,
            action: call.action,
            payload: call.payload,
          },
          { dir: "CSMS>", kind: "result", id, payload: reply.result },
        );
        const decoded = this.adapter.decodeResult(
          this.protocolState,
          call,
          reply.result,
          this.now(),
        );
        this.protocolState = decoded.state;
        for (const command of decoded.commands) this.dispatch(command);
      }
    } finally {
      this.pumping = false;
    }
  }
}
