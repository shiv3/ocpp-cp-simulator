import {
  OCPP16_RPC_DIALECT,
  OCPP21_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  type RpcDialect,
} from "../dialects";
import {
  decodeFrame,
  type RpcCallFrame,
  type RpcCallResultErrorFrame,
  type RpcDecodeError,
  type RpcFrame,
  type RpcSendFrame,
} from "../frames";
import type { RpcClock } from "../platformClock";
import {
  RpcEndpoint,
  RpcHandlerError,
  type RpcProtocolProblem,
} from "../RpcEndpoint";
import { ocppSchemaValidator, type OcppSchemaVersion } from "../validation";
import type { RpcLink } from "./memoryLink";

/** The OCPP-J versions the mock CSMS speaks. */
export type MockCsmsVersion = OcppSchemaVersion;

/** What a CALL or SEND carried: its id, action and payload. */
export interface MockCsmsMessage {
  readonly messageId: string;
  readonly action: string;
  readonly payload: unknown;
}

/**
 * How the mock answers a CALL: a fixed CALLRESULT payload, or a function of
 * the request that returns one (sync or async). A function that throws
 * `RpcHandlerError` answers with that CALLERROR; any other throw answers
 * `InternalError`.
 */
export type MockCsmsAnswer =
  | ((payload: unknown, call: MockCsmsMessage) => unknown)
  | object
  | string
  | number
  | boolean
  | null;

/** One frame on the link, as the mock saw it. */
export interface MockCsmsFrame {
  /** `in`: from the station; `out`: written by the mock. */
  readonly direction: "in" | "out";
  readonly raw: string;
  readonly frame: RpcFrame | RpcDecodeError;
}

export interface MockCsmsOptions {
  readonly version: MockCsmsVersion;
  /** The CSMS end of a link (`createMemoryLink().csms`, or any `RpcLink`). */
  readonly link: RpcLink;
  /** Answers by action; more can be added with `answer`. */
  readonly answers?: Readonly<Record<string, MockCsmsAnswer>>;
  /** The answer to a CALL whose action has none. Without it such a CALL is
   *  answered `NotImplemented`, as `RpcEndpoint` does. */
  readonly fallback?: MockCsmsAnswer;
  /** Check station requests and CALLRESULTs against the OCA schemas
   *  (default false: the mock takes any payload). */
  readonly validate?: boolean;
  /** Timers for the mock's own call timeouts; pass a `ManualClock` to keep
   *  a test off the platform timers. */
  readonly clock?: RpcClock;
  /** How long `call` waits for the station (default 30 s). */
  readonly callTimeoutMs?: number;
  /** Prefix of the message ids the mock writes (default `csms-`). */
  readonly messageIdPrefix?: string;
}

const DIALECTS: Record<MockCsmsVersion, RpcDialect> = {
  "1.6": OCPP16_RPC_DIALECT,
  "2.0.1": OCPP2X_RPC_DIALECT,
  "2.1": OCPP21_RPC_DIALECT,
};

interface FrameWaiter {
  readonly match: (frame: MockCsmsFrame) => boolean;
  readonly resolve: (frame: MockCsmsFrame) => void;
}

interface CallWaiter {
  readonly action: string;
  readonly resolve: (call: MockCsmsMessage) => void;
}

/**
 * A scriptable CSMS for tests, built on `RpcEndpoint`: it answers the
 * station's CALLs by action, sends CSMS-initiated CALLs (and on 2.1 SENDs and
 * CALLRESULTERRORs), and records every frame in both directions. It has no
 * built-in OCPP behaviour: every answer is the test's.
 */
export class MockCsms {
  readonly version: MockCsmsVersion;
  /** The endpoint underneath, for anything this class does not wrap. */
  readonly endpoint: RpcEndpoint;
  /** Every frame in both directions, in order. */
  readonly frames: MockCsmsFrame[] = [];
  /** What the endpoint reported as malformed, unmatched or undeliverable. */
  readonly problems: RpcProtocolProblem[] = [];
  /** OCPP 2.1 CALLRESULTERRORs the station sent. */
  readonly callResultErrors: RpcCallResultErrorFrame[] = [];
  private readonly link: RpcLink;
  private readonly fallback: MockCsmsAnswer | undefined;
  private readonly answered = new Set<string>();
  private readonly consumed = new Map<string, number>();
  private readonly waiters: CallWaiter[] = [];
  private readonly frameWaiters: FrameWaiter[] = [];

  constructor(options: MockCsmsOptions) {
    const dialect = DIALECTS[options.version];
    const prefix = options.messageIdPrefix ?? "csms-";
    let n = 0;
    this.version = options.version;
    this.link = options.link;
    this.fallback = options.fallback;
    this.endpoint = new RpcEndpoint({
      dialect,
      nextMessageId: () => `${prefix}${++n}`,
      send: (raw) => {
        this.link.send(raw);
        this.record("out", raw);
      },
      ...(options.clock ? { clock: options.clock } : {}),
      ...(options.callTimeoutMs === undefined
        ? {}
        : { callTimeoutMs: options.callTimeoutMs }),
      ...(options.validate
        ? { validate: ocppSchemaValidator(options.version) }
        : {}),
      onProtocolError: (problem) => this.problems.push(problem),
      onCallResultError: (frame) => this.callResultErrors.push(frame),
    });
    for (const [action, answer] of Object.entries(options.answers ?? {}))
      this.answer(action, answer);
    this.link.onMessage((raw) => this.receive(raw));
    this.link.onClose(({ code, reason }) =>
      this.endpoint.close(`link closed (${code}${reason ? ` ${reason}` : ""})`),
    );
  }

  /** Answer CALLs for `action` with `answer`; replaces an earlier one. */
  answer(action: string, answer: MockCsmsAnswer): void {
    this.answered.add(action);
    this.endpoint.handle(action, (payload, context) =>
      typeof answer === "function"
        ? (answer as (p: unknown, c: MockCsmsMessage) => unknown)(payload, {
            messageId: context.messageId,
            action,
            payload,
          })
        : answer,
    );
  }

  /** Take CALLs for `action` and never answer them: they are recorded,
   *  and the station's own timeout decides what happens next. */
  noAnswer(action: string): void {
    this.answer(action, () => new Promise<never>(() => {}));
  }

  /** Answer CALLs for `action` with a CALLERROR. */
  answerError(
    action: string,
    errorCode: string,
    errorDescription = "",
    errorDetails?: object,
  ): void {
    this.answer(action, () => {
      throw new RpcHandlerError(errorCode, errorDescription, errorDetails);
    });
  }

  /** Take SENDs for `action` (OCPP 2.1). Every SEND is recorded whether or
   *  not it is taken; an untaken one is also listed in `problems` as
   *  `unhandled-send`. */
  acceptSend(
    action: string,
    handler: (payload: unknown, send: MockCsmsMessage) => void = () => {},
  ): void {
    this.endpoint.handleSend(action, (payload, context) =>
      handler(payload, { messageId: context.messageId, action, payload }),
    );
  }

  /** Send a CSMS-initiated CALL; resolves with the station's CALLRESULT
   *  payload, rejects as `RpcEndpoint.call` does. */
  call(action: string, payload: unknown): Promise<unknown> {
    return this.endpoint.call(action, payload);
  }

  /** Send an OCPP 2.1 SEND and return its message id. */
  send(action: string, payload: unknown): string {
    return this.endpoint.send(action, payload);
  }

  /** Answer a station CALLRESULT with an OCPP 2.1 CALLRESULTERROR. */
  sendCallResultError(
    messageId: string,
    errorCode: string,
    errorDescription: string,
    errorDetails?: object,
  ): void {
    this.endpoint.sendCallResultError(
      messageId,
      errorCode,
      errorDescription,
      errorDetails,
    );
  }

  /** Write one text frame as given, valid or not. */
  sendRaw(raw: string): void {
    this.link.send(raw);
    this.record("out", raw);
  }

  /** The CALLs the station sent, optionally of one action, in order. */
  calls(action?: string): MockCsmsMessage[] {
    return this.messagesOf("call", action);
  }

  /** The SENDs the station sent (OCPP 2.1), optionally of one action. */
  sends(action?: string): MockCsmsMessage[] {
    return this.messagesOf("send", action);
  }

  /**
   * The next station CALL of `action` that no earlier `waitForCall` for that
   * action returned: one already received resolves at once, else the promise
   * waits for it. It has no timeout of its own; the test runner's covers it.
   */
  waitForCall(action: string): Promise<MockCsmsMessage> {
    const index = this.consumed.get(action) ?? 0;
    const call = this.calls(action)[index];
    if (call !== undefined) {
      this.consumed.set(action, index + 1);
      return Promise.resolve(call);
    }
    return new Promise((resolve) => this.waiters.push({ action, resolve }));
  }

  /**
   * The first recorded frame, in either direction, that `match` accepts:
   * one already recorded resolves at once, else the promise waits for it.
   * No timeout of its own, like `waitForCall`.
   */
  waitForFrame(
    match: (frame: MockCsmsFrame) => boolean,
  ): Promise<MockCsmsFrame> {
    const existing = this.frames.find(match);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve) => this.frameWaiters.push({ match, resolve }));
  }

  /** Close the link from the CSMS end. */
  close(code?: number, reason?: string): void {
    this.link.close(code, reason);
  }

  private receive(raw: string): void {
    const frame = this.record("in", raw);
    if (frame.kind === "call") {
      if (this.fallback !== undefined && !this.answered.has(frame.action))
        this.answer(frame.action, this.fallback);
      this.wake(frame);
    }
    this.endpoint.receive(raw);
  }

  private wake(frame: RpcCallFrame): void {
    const i = this.waiters.findIndex((w) => w.action === frame.action);
    if (i < 0) return;
    const [waiter] = this.waiters.splice(i, 1);
    this.consumed.set(frame.action, (this.consumed.get(frame.action) ?? 0) + 1);
    waiter.resolve({
      messageId: frame.messageId,
      action: frame.action,
      payload: frame.payload,
    });
  }

  private record(
    direction: "in" | "out",
    raw: string,
  ): RpcFrame | RpcDecodeError {
    const frame = decodeFrame(raw, { ocpp21: this.version === "2.1" });
    const entry: MockCsmsFrame = { direction, raw, frame };
    this.frames.push(entry);
    for (const waiter of [...this.frameWaiters]) {
      if (!waiter.match(entry)) continue;
      this.frameWaiters.splice(this.frameWaiters.indexOf(waiter), 1);
      waiter.resolve(entry);
    }
    return frame;
  }

  private messagesOf(
    kind: "call" | "send",
    action?: string,
  ): MockCsmsMessage[] {
    const out: MockCsmsMessage[] = [];
    for (const { direction, frame } of this.frames) {
      if (direction !== "in" || frame.kind !== kind) continue;
      const message = frame as RpcCallFrame | RpcSendFrame;
      if (action !== undefined && message.action !== action) continue;
      out.push({
        messageId: message.messageId,
        action: message.action,
        payload: message.payload,
      });
    }
    return out;
  }
}

/** A new mock CSMS; shorthand for `new MockCsms(options)`. */
export function createMockCsms(options: MockCsmsOptions): MockCsms {
  return new MockCsms(options);
}
