import { createStation, defineOffer } from "@open-ocpp-stack/ocpp-ts";
import {
  NotTransmittedError,
  type CallFailure,
  type Clock,
  type Scheduler,
} from "@open-ocpp-stack/ocpp-ts/rpc";
import {
  claimFrames,
  noReply,
  onInvalidCall,
  submitUnchecked,
} from "@open-ocpp-stack/ocpp-ts/rpc/testing";
import { actionCatalog } from "@open-ocpp-stack/ocpp-ts/model";
import {
  close as closeConnection,
  connectWebSocket,
  type ClientAdapter,
  type ClientSocket,
  type SocketListener,
} from "@open-ocpp-stack/ocpp-ts/transports/websocket";
import { decodeFrame, type OcppFrame } from "@open-ocpp-stack/ocpp-ts/wire";
import { schemas as v16 } from "@open-ocpp-stack/ocpp-ts/validation/v16";
import { schemas as v201 } from "@open-ocpp-stack/ocpp-ts/validation/v201";
import { schemas as v21 } from "@open-ocpp-stack/ocpp-ts/validation/v21";
import type { SimClock } from "../../../shared/clock";
import { completionOf, type Settlement } from "../network-sim";
import type { OcppSocket } from "../wsUrlWithBasic";
import { WS_READY_STATE } from "./readyState";

/** `make`, called at the first use only. */
function once<T>(make: () => T): () => T {
  let made: { readonly value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

/**
 * The versions an OCPP-J station speaks, with the SDK's schema set of each:
 * one offer per version for every station of the process, since a station with
 * an offer of its own compiles each schema again. Sharing it is safe: an offer
 * is a frozen `{ version, binding }`, and what the SDK keeps behind it is a
 * validator whose only state is the schemas it has compiled. No session writes
 * to it, and none of these offers has `extensions`, `compatibility` or a
 * `capture`, which could carry something of one station to another.
 */
const OFFERS = {
  "1.6": once(() =>
    defineOffer({ version: "1.6", binding: "json", schemas: v16 }),
  ),
  "2.0.1": once(() =>
    defineOffer({ version: "2.0.1", binding: "json", schemas: v201 }),
  ),
  "2.1": once(() =>
    defineOffer({ version: "2.1", binding: "json", schemas: v21 }),
  ),
} as const;

export type SessionVersion = keyof typeof OFFERS;

/** The largest limit the SDK takes (2^31 - 1): no bound, in practice. */
const NO_BOUND = 2_147_483_647;

/**
 * The CALLs the SDK's catalog has a CSMS send to a station, per version
 * (lot 8). One it sends only to a Local Controller (PublishFirmware) the SDK
 * would answer NotSupported: the station answers it itself.
 */
const CSMS_CALLS: Readonly<Record<SessionVersion, ReadonlySet<string>>> = {
  "1.6": csmsCallsOf("1.6"),
  "2.0.1": csmsCallsOf("2.0.1"),
  "2.1": csmsCallsOf("2.1"),
};

function csmsCallsOf(version: SessionVersion): ReadonlySet<string> {
  return new Set(
    Object.entries(actionCatalog[version])
      .filter(([, rules]) =>
        rules.CALL.some((c) => c.sender === "csms" && c.receiver === "station"),
      )
      .map(([action]) => action),
  );
}

/** A JSON session, as `claimFrames` takes it. */
type JsonSession = Parameters<typeof claimFrames>[0];

/**
 * What a CALL of the session became. `reply`: the payload of the
 * CALLRESULT the SDK refused (`invalid-response`), as the CSMS sent it.
 */
export type SessionCallOutcome =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly error: CallFailure;
      readonly reply?: unknown;
    };

/**
 * `submitUnchecked` over an action and a payload the station checked itself
 * (its outgoing warnings, its overrides): the SDK types each action of each
 * version, which a station that sends any of them by name cannot name.
 */
const submitAny = submitUnchecked as unknown as (
  session: JsonSession,
  action: string,
  request: unknown,
  options: { readonly deadlines: Record<string, number | null> },
) => { readonly outcome: Promise<SessionCallOutcome> };

/** What a station session hands back to the socket that owns it. */
export interface StationSessionHooks {
  /** Each text the CSMS sent that the session does not read: see `onCall`. */
  readonly onText: (raw: string) => void;
  /**
   * A CALL the SDK admitted (lot 8): one the catalog has the CSMS send a
   * station, with four elements, its payload valid or not. The station
   * handles and answers it as any other text; the promise settles once it is
   * done with it (answered, left unanswered or taken by an interceptor), and
   * the SDK, which held the CALL in flight until then, writes nothing for it
   * (`noReply`).
   */
  readonly onCall: (raw: string, messageId: string) => Promise<void>;
  /**
   * The reply to a CALL of the session, before the session reads it: the
   * station observes it, and `true` takes it from the session (an
   * interceptor consumed it), whose CALL then waits until its deadline.
   * `frame`: the text, decoded.
   */
  readonly onReply: (raw: string, frame: OcppFrame) => boolean;
  /**
   * Writes a text of the session through the network simulation, as the
   * station writes its own: `false`, or a throw, when it took none of it,
   * else `onSettled` tells what became of it.
   */
  readonly write: (
    raw: string,
    onSettled: (settlement: Settlement) => void,
  ) => boolean;
}

/**
 * One ocpp-ts station session over a socket that the station's own opener
 * already opened (security profiles, TLS, proxies and the refusal probe stay
 * the opener's until #1057). Lot 5 of the migration to ocpp-ts: the session
 * sits above the network simulation, which hands it every frame the CSMS
 * sent. It correlates the CALLs it sends (`call`) and claims every other
 * frame, which the station's own correlation answers. The station writes its
 * own frames to the simulation, beside the session; what the session writes
 * goes through the same simulation (`hooks.write`). The pings stay the
 * station's.
 */
export interface StationSession {
  /**
   * Settles once the session reads frames: `true`, or `false` when the SDK
   * refused the connection (the reason went to `onRefused`), and the opener
   * then closes the socket. What the socket told before is kept for it.
   */
  readonly ready: Promise<boolean>;
  /**
   * Sends a CALL with the id `messageId`, which the station chose, and
   * correlates its reply. `onSettled` gets the settlement of its text in the
   * network simulation. No queue or write deadline: the simulation may hold
   * a text as long as its rules say. Never rejects.
   */
  call(
    messageId: string,
    action: string,
    payload: unknown,
    options: {
      readonly responseMs: number;
      readonly onSettled: (settlement: Settlement) => void;
      /** Its text reached the network simulation. */
      readonly onHanded?: () => void;
    },
  ): Promise<SessionCallOutcome>;
  /** The socket's events: a text once the network simulation released it. */
  received(raw: string): void;
  closed(code: number, clean: boolean): void;
  errored(): void;
  /** Ends the session; the opener closes the socket. */
  dispose(): void;
}

/** The SDK's clock and scheduler, on the station's clock. */
function portsOf(clock: SimClock): { clock: Clock; scheduler: Scheduler } {
  return {
    clock: { now: () => clock.now(), date: () => new Date(clock.now()) },
    scheduler: {
      schedule(delayMs, task) {
        if (Number.isNaN(delayMs)) throw new RangeError("delay is NaN");
        // NO_BOUND is no bound: a timer for it would be armed for each write.
        if (delayMs >= NO_BOUND) return () => {};
        const handle = clock.setTimeout(task, Math.max(0, delayMs));
        return () => clock.clearTimeout(handle);
      },
    },
  };
}

/**
 * The type and the id at the start of a text without spaces, as JSON encoders
 * write it. An id with an escape does not match: its text has to be parsed.
 */
const HEAD = /^\[([2-6]),"([^"\\]*)",/;

/** The id of a CALL text that the session wrote: `[2,"<id>",...]`. */
function callIdOf(text: string): string | undefined {
  const head = HEAD.exec(text);
  if (head !== null) return head[1] === "2" ? head[2] : undefined;
  try {
    const frame: unknown = JSON.parse(text);
    return Array.isArray(frame) &&
      frame[0] === 2 &&
      typeof frame[1] === "string"
      ? frame[1]
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A one-shot client adapter: its `open` gives the socket it was handed, as
 * the SDK's `ClientSocket`. Events reach the SDK's listener once it listens,
 * the earlier ones first.
 */
function adopted(
  ws: OcppSocket,
  protocol: string,
  write: (text: string, done: (error?: unknown) => void) => void,
) {
  const early: Array<(to: SocketListener) => void> = [];
  let listener: SocketListener | undefined;
  const tell = (event: (to: SocketListener) => void) => {
    if (listener) event(listener);
    else early.push(event);
  };
  const socket: ClientSocket = {
    get readyState() {
      return ws.readyState;
    },
    protocol,
    // The SDK writes with `sendWithCompletion` when a socket has it.
    send: (text) => write(text, () => {}),
    sendWithCompletion: write,
    // The opener closes the socket; its end reaches the session through
    // `closed`.
    close: () => {},
    listen(to) {
      listener = to;
      for (const event of early.splice(0)) event(to);
    },
  };
  const adapter: ClientAdapter = {
    open(_url, _protocols, _limits, done) {
      done({ kind: "open", socket });
      return () => {};
    },
  };
  return { adapter, tell };
}

/** Opens the session of one connection over `ws`, which is open. */
export function openStationSession(params: {
  readonly ws: OcppSocket;
  /** The subprotocol the opener checked. */
  readonly protocol: string;
  readonly version: SessionVersion;
  readonly url: string;
  readonly identity: string;
  /** The station's clock, which times the session's deadlines. */
  readonly clock: SimClock;
  readonly hooks: StationSessionHooks;
  readonly onRefused: (reason: string) => void;
}): StationSession {
  const { ws, version, hooks } = params;
  /** The CALLs of the session waiting for their reply, by id. */
  const calls = new Map<
    string,
    { onSettled(s: Settlement): void; onHanded?(): void }
  >();
  /** The payload of each CALLRESULT the session read for one of them. */
  const replies = new Map<string, unknown>();
  /**
   * The reply a text is to one of `calls`, or undefined. The head alone rules
   * out every other text; it does not make a reply, for a malformed one is the
   * station's to judge. The text is decoded here, not read from the SDK's
   * `ReceivedFrame.decoded`, which costs a frozen copy as well.
   */
  const replyOf = (raw: string) => {
    const head = HEAD.exec(raw);
    if (head !== null) {
      const [, type, id] = head;
      if ((type !== "3" && type !== "4") || !calls.has(id!)) return undefined;
    }
    const decoded = decodeFrame(raw, { version });
    if (!decoded.ok) return undefined;
    const { frame } = decoded;
    return (frame[0] === 3 || frame[0] === 4) && calls.has(frame[1])
      ? frame
      : undefined;
  };
  const csmsCalls = CSMS_CALLS[version];
  /**
   * The CALL a text is that the SDK admits for the station, or undefined:
   * one of an action in `csmsCalls`, with four elements. The head alone rules
   * out every other kind of frame, as in `replyOf`; a signed CALL (five
   * elements) stays the station's, which the SDK would drop unseen.
   */
  const csmsCallOf = (raw: string) => {
    const head = HEAD.exec(raw);
    if (head !== null && head[1] !== "2") return undefined;
    const decoded = decodeFrame(raw, { version });
    if (!decoded.ok) return undefined;
    const { frame } = decoded;
    return frame[0] === 2 && frame.length === 4 && csmsCalls.has(frame[2])
      ? frame
      : undefined;
  };
  /** The text of each CALL the SDK admitted, by id, until its middleware. */
  const inbound = new Map<string, string>();
  /**
   * The id of each CALL the SDK admitted, until the station is done with it.
   * The SDK drops a CALL whose id it holds, or answers it GenericError when
   * its payload differs, where the station answered a reused id itself: such
   * a CALL is the station's, as before the SDK admitted any.
   */
  const admitted = new Set<string>();
  const wroteNothing = () => ws.readyState !== WS_READY_STATE.OPEN;

  const write = (text: string, done: (error?: unknown) => void) => {
    // Every CALL is in `calls` before the session writes its text.
    const id = calls.size > 0 ? callIdOf(text) : undefined;
    const onSettled = (settlement: Settlement) => {
      if (id !== undefined) calls.get(id)?.onSettled(settlement);
      done(completionOf(settlement, wroteNothing()));
    };
    let accepted: boolean;
    try {
      accepted = hooks.write(text, onSettled);
    } catch (error) {
      // The pass-through path writes at once, outside the pipeline.
      done(
        wroteNothing()
          ? new NotTransmittedError("the socket is not open")
          : error,
      );
      return;
    }
    if (!accepted) {
      done(new NotTransmittedError("the network simulation refused the text"));
    } else if (id !== undefined) {
      calls.get(id)?.onHanded?.();
    }
  };

  const { adapter, tell } = adopted(ws, params.protocol, write);
  // The id of the CALL being submitted, which the station chose.
  let nextId: string | undefined;
  const station = createStation({
    offers: [OFFERS[version]()],
    ids: {
      next() {
        const id = nextId ?? crypto.randomUUID();
        nextId = undefined;
        return id;
      },
    },
    ...portsOf(params.clock),
    // The station answers every CALL itself, in its own time: no bound on
    // how many at once nor on how long, as before the session.
    middleware: [
      async (context) => {
        const raw = inbound.get(context.messageId);
        inbound.delete(context.messageId);
        try {
          if (raw !== undefined) await hooks.onCall(raw, context.messageId);
        } finally {
          admitted.delete(context.messageId);
        }
        return noReply();
      },
    ],
    handlers: {
      maxInFlight: NO_BOUND,
      maxOverdue: NO_BOUND,
      deadlineMs: null,
    },
  });
  let session: JsonSession | undefined;
  let connection: { readonly state: string } | undefined;
  let disposed = false;
  const ready = connectWebSocket(station, {
    url: params.url,
    identity: params.identity,
    client: adapter,
    // The station's PingTimer pings, and its opener timed the handshake.
    // Nor did the station bound the size of a text it reads (its socket
    // keeps `maxPayloadBytes`) or how long the network simulation holds a
    // text it writes. Past either bound the SDK would stop reading and ask
    // a close that `adopted` does not forward, leaving the socket open and
    // deaf; with no bound, the only close the SDK asks is that of `dispose`.
    limits: {
      pingIntervalMs: 0,
      maxFrameBytes: NO_BOUND,
      writeTimeoutMs: NO_BOUND,
    },
    onSession(opened) {
      const json = opened as JsonSession;
      session = json;
      // Lot 8: the SDK admits the CSMS's CALLs, invalid payloads included
      // (`onInvalidCall`), and the station answers them through the
      // middleware. A CALL of an action the catalog has no CSMS send, or a
      // signed one, is the station's: it answers those as it always did,
      // where the SDK would answer NotImplemented or drop it unseen.
      onInvalidCall(json, () => noReply());
      claimFrames(json, (frame) => {
        const call = csmsCallOf(frame.raw);
        if (call !== undefined && !admitted.has(call[1])) {
          admitted.add(call[1]);
          inbound.set(call[1], frame.raw);
          return false;
        }
        const reply = replyOf(frame.raw);
        if (reply !== undefined) {
          if (reply[0] === 3) replies.set(reply[1], reply[2]);
          return hooks.onReply(frame.raw, reply);
        }
        hooks.onText(frame.raw);
        return true;
      });
    },
  }).then(
    (connected) => {
      if (!connected.ok) {
        params.onRefused(connected.error.kind);
        return false;
      }
      connection = connected.value;
      if (disposed) void closeConnection(connected.value).catch(() => {});
      return true;
    },
    (error: unknown) => {
      params.onRefused(error instanceof Error ? error.message : String(error));
      return false;
    },
  );
  return {
    ready,
    async call(messageId, action, payload, options) {
      const live = (await ready) ? session : undefined;
      if (live === undefined || disposed) {
        return {
          ok: false,
          error: { kind: "closed", cause: new Error("no session") },
        };
      }
      calls.set(messageId, options);
      try {
        nextId = messageId;
        const operation = submitAny(live, action, payload, {
          deadlines: {
            queueMs: null,
            writeMs: null,
            responseMs: options.responseMs,
          },
        });
        nextId = undefined;
        const outcome = await operation.outcome;
        if (!outcome.ok && outcome.error.kind === "invalid-response") {
          return { ...outcome, reply: replies.get(messageId) };
        }
        return outcome;
      } catch (error) {
        return { ok: false, error: { kind: "transport", cause: error } };
      } finally {
        nextId = undefined;
        calls.delete(messageId);
        replies.delete(messageId);
      }
    },
    received: (raw) => tell((to) => to.text(raw)),
    closed: (code, clean) => tell((to) => to.close(code, clean)),
    errored: () => tell((to) => to.error()),
    dispose() {
      disposed = true;
      if (connection !== undefined) {
        void closeConnection(connection as never).catch(() => {});
      }
    },
  };
}
