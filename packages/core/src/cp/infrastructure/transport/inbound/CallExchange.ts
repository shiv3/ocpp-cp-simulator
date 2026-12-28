import type { IncomingCallCompletion } from "../../../domain/charge-point/ChargePointEvents";
import type { GenerationToken } from "../network-sim/NetworkSimController";
import type {
  FrameDropReason,
  Settlement,
} from "../network-sim/NetworkSimPipeline";
import type {
  EffectDroppedHandler,
  ResponseEffectQueue,
} from "../network-sim/ResponseEffectQueue";

/** Where an exchange is in its life; see {@link CallExchange}. */
export type ExchangeState = "open" | "answered" | "suppressed" | "abandoned";

/** Why an answer did not reach the CSMS. */
export type ExchangeDropReason =
  | FrameDropReason
  /** The connection changed first, or the exchange was abandoned. */
  | "stale"
  /** The exchange was suppressed: nothing was meant to be sent. */
  | "suppressed";

/** How an answer ended. Always resolves, never rejects. */
export type ExchangeSettlement =
  | { readonly delivered: true }
  | { readonly delivered: false; readonly reason: ExchangeDropReason };

export class CallExchangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CallExchangeError";
  }
}

export interface AnswerOptions {
  /**
   * Work that follows the answer once the transport settled it; it runs under
   * the rules of the {@link ResponseEffectQueue} (not on a stale connection,
   * not after a station-initiated close). It is told how the response ended:
   * `written` when the answer reached the wire, anything else when the effect
   * runs although the answer did not (a failed write, a network close).
   */
  readonly effect?: (outcome: Settlement["outcome"]) => void;
  /** Told once if `effect` will not run. */
  readonly onEffectDropped?: EffectDroppedHandler;
  /** The `errorDetails` of a CALLERROR (default `{}`); ignored by a CALLRESULT. */
  readonly errorDetails?: Record<string, unknown>;
  /**
   * A CALLERROR whose code and texts a user chose (a scenario, a behavior, an
   * inbound policy or override): written as given, with a code the version
   * may not define (docs/analyses/ocpp-protocol-stack.md#the-sdk-codec).
   * Absent, the CALLERROR is the station's own and the SDK refuses a code
   * outside the version's table. Ignored by a CALLRESULT.
   */
  readonly expert?: boolean;
}

/** A default behavior's effect carries the hook that ends its scope when dropped. */
function droppedHookOf(effect: unknown): (() => void) | undefined {
  const hook = (effect as { onDropped?: () => void } | undefined)?.onDropped;
  return hook;
}

/** What an exchange needs from the adapter that owns the socket. */
export interface CallExchangeDeps {
  readonly action: string;
  readonly messageId: string;
  /** The connection generation the CALL arrived on. */
  readonly generation: GenerationToken;
  isGenerationCurrent(generation: GenerationToken): boolean;
  /** Announce the chosen answer (`incomingCallCompleted`), before the transport sees it. */
  announce(completion: IncomingCallCompletion): void;
  /** Hand a CALLRESULT to the transport. */
  writeResult(
    payload: unknown,
    generation: GenerationToken,
    onSettled: ((settlement: Settlement) => void) | undefined,
  ): void;
  /** Hand a CALLERROR to the transport: the station's own (`nominal`), or
   *  one a user chose, written as given (`expert`, {@link AnswerOptions.expert}). */
  writeError(
    errorCode: string,
    errorDescription: string,
    generation: GenerationToken,
    onSettled: ((settlement: Settlement) => void) | undefined,
    errorDetails?: Record<string, unknown>,
    encoding?: "nominal" | "expert",
  ): void;
  /** Hand an arbitrary text frame to the transport, as given. Absent where
   *  the transport cannot write one. */
  writeRaw?(
    frame: string,
    generation: GenerationToken,
    onSettled: ((settlement: Settlement) => void) | undefined,
  ): void;
  /** Run `callback` after `delayMs` on the station's clock. Absent: the
   *  global timer. */
  schedule?(delayMs: number, callback: () => void): void;
  readonly effects: ResponseEffectQueue;
  warn(message: string): void;
}

/**
 * One inbound CSMS CALL and its single answer (docs/concepts/charger-engine.md,
 * "CallExchange and InboundCallGate").
 *
 * - `open`: nothing decided yet.
 * - `answered`: a CALLRESULT or CALLERROR was handed to the transport.
 * - `suppressed`: the CALL is left unanswered on purpose (an `ignore` policy,
 *   a `none` answer).
 * - `abandoned`: the connection changed before an answer: nothing is sent.
 *
 * The first answer is sent; a second one is not sent and throws
 * {@link CallExchangeError}. Every answer is synchronous up to the transport,
 * never deferred by a microtask (#456); the promise it returns only reports
 * how it ended.
 *
 * Two ways to answer. {@link CallExchange.respond} / `respondError` observe the
 * answer: the transport is given a settlement hook and the returned promise
 * says whether the frame was written. {@link CallExchange.reply} /
 * `replyError` do not: no hook is given to the transport unless the answer
 * carries an effect, which keeps the default path exactly as it was (a frame
 * that was dropped with no hook is logged by the transport as a discard).
 */
export class CallExchange {
  private _state: ExchangeState = "open";
  private readonly closedListeners: Array<() => void> = [];
  private _delayMs = 0;
  private resolveSettled!: (settlement: ExchangeSettlement) => void;
  /**
   * How the exchange ended: the outcome of an observed answer (`respond`,
   * `respondError`), `suppressed`, or `stale` when abandoned. An unobserved
   * `reply` never resolves it.
   */
  readonly settled: Promise<ExchangeSettlement>;

  constructor(private readonly deps: CallExchangeDeps) {
    this.settled = new Promise<ExchangeSettlement>((resolve) => {
      this.resolveSettled = resolve;
    });
  }

  /**
   * Call `listener` once the exchange leaves `open` (answered, suppressed or
   * abandoned); at once if it already has. For bookkeeping that follows open
   * exchanges.
   */
  onClosed(listener: () => void): void {
    if (this._state !== "open") listener();
    else this.closedListeners.push(listener);
  }

  private closed(): void {
    for (const listener of this.closedListeners.splice(0)) listener();
  }

  get state(): ExchangeState {
    return this._state;
  }

  get action(): string {
    return this.deps.action;
  }

  get messageId(): string {
    return this.deps.messageId;
  }

  /** Answer with a CALLRESULT and observe how it ended. */
  respond(
    payload: unknown,
    options: AnswerOptions = {},
  ): Promise<ExchangeSettlement> {
    return this.answerResult(payload, options, true);
  }

  /** Answer with a CALLERROR and observe how it ended. */
  respondError(
    errorCode: string,
    errorDescription: string,
    options: AnswerOptions = {},
  ): Promise<ExchangeSettlement> {
    return this.answerError(errorCode, errorDescription, options, true);
  }

  /**
   * Hold the write of the answer back by `delayMs` (a response override of
   * mode `delay`). The answer is still decided, announced and counted as the
   * one answer at once; only the frame is late.
   */
  delayAnswer(delayMs: number): void {
    this._delayMs = Math.max(0, delayMs);
  }

  /**
   * Answer with `frame` written as given, valid OCPP-J or not (a response
   * override of mode `raw` or `callResultError`). Announced as a CALLERROR
   * when the frame is a type 4 array, as a CALLRESULT otherwise. Not
   * observed.
   */
  replyRaw(
    frame: string,
    completion?: { outcome: "CallResult" },
    options: AnswerOptions = {},
  ): void {
    const writeRaw = this.deps.writeRaw;
    if (!writeRaw) {
      throw new CallExchangeError(
        `${this.deps.action}: this transport cannot write a raw answer`,
      );
    }
    void this.answer(
      completion ?? completionOfFrame(frame),
      options,
      false,
      (onSettled) => writeRaw(frame, this.deps.generation, onSettled),
    );
  }

  /** Answer with a CALLRESULT without observing it (see the class comment). */
  reply(payload: unknown, options: AnswerOptions = {}): void {
    void this.answerResult(payload, options, false);
  }

  /**
   * The station failed while it handled the CALL. An open exchange answers
   * with the one CALLERROR a failure has, `InternalError` (its description
   * cut to the string[255] of OCPP-J 2.x Part 4 §4.2.3), and is abandoned
   * when even that cannot be written: it is closed either way, so whoever
   * holds the CALL lets it go. One that is no longer open is left as it is,
   * so a failure never makes a second answer.
   */
  fail(error: unknown): void {
    if (this._state !== "open") return;
    const description = error instanceof Error ? error.message : String(error);
    try {
      this.replyError("InternalError", description.slice(0, 255));
    } catch (refused) {
      this.deps.warn(
        `${this.deps.action} InternalError not written either: ${String(refused)}`,
      );
      this.abandon();
    }
  }

  /** Answer with a CALLERROR without observing it (see the class comment). */
  replyError(
    errorCode: string,
    errorDescription: string,
    options: AnswerOptions = {},
  ): void {
    void this.answerError(errorCode, errorDescription, options, false);
  }

  private answerResult(
    payload: unknown,
    options: AnswerOptions,
    observe: boolean,
  ): Promise<ExchangeSettlement> {
    return this.answer(
      { outcome: "CallResult" },
      options,
      observe,
      (onSettled) =>
        this.deps.writeResult(payload, this.deps.generation, onSettled),
    );
  }

  private answerError(
    errorCode: string,
    errorDescription: string,
    options: AnswerOptions,
    observe: boolean,
  ): Promise<ExchangeSettlement> {
    return this.answer(
      { outcome: "CallError", errorCode },
      options,
      observe,
      (onSettled) =>
        this.deps.writeError(
          errorCode,
          errorDescription,
          this.deps.generation,
          onSettled,
          options.errorDetails,
          options.expert ? "expert" : "nominal",
        ),
    );
  }

  /** Leave the CALL unanswered on purpose. */
  suppress(): Promise<ExchangeSettlement> {
    this.requireNotAnswered();
    if (this._state === "abandoned") return this.settled;
    this._state = "suppressed";
    this.deps.announce({
      action: this.deps.action,
      messageId: this.deps.messageId,
      outcome: "NoResponse",
    });
    this.resolveSettled({ delivered: false, reason: "suppressed" });
    this.closed();
    return this.settled;
  }

  /**
   * The connection went away before an answer. Nothing is sent, ever, for
   * this CALL; an answer that comes later settles `stale`. Does nothing once
   * the exchange is no longer open.
   */
  abandon(): void {
    if (this._state !== "open") return;
    this._state = "abandoned";
    this.deps.announce({
      action: this.deps.action,
      messageId: this.deps.messageId,
      outcome: "NoResponse",
    });
    this.resolveSettled({ delivered: false, reason: "stale" });
    this.closed();
  }

  private announcedAnswer = false;

  private requireNotAnswered(): void {
    if (this._state === "answered" || this._state === "suppressed") {
      throw new CallExchangeError(
        `${this.deps.action} ${this.deps.messageId} is already ${this._state}; a CALL gets one answer`,
      );
    }
  }

  private answer(
    completion:
      { outcome: "CallResult" } | { outcome: "CallError"; errorCode: string },
    options: AnswerOptions,
    observe: boolean,
    write: (onSettled: ((settlement: Settlement) => void) | undefined) => void,
  ): Promise<ExchangeSettlement> {
    this.requireNotAnswered();
    if (this._state === "abandoned") {
      (options.onEffectDropped ?? droppedHookOf(options.effect))?.("stale");
      return this.settled;
    }
    if (!this.deps.isGenerationCurrent(this.deps.generation)) {
      this.deps.warn(
        `${this.deps.action} answered after the connection changed; not sent`,
      );
      this.abandon();
      (options.onEffectDropped ?? droppedHookOf(options.effect))?.("stale");
      return this.settled;
    }

    const effectSettled = options.effect
      ? this.deps.effects.register(
          this.deps.generation,
          options.effect,
          options.onEffectDropped ?? droppedHookOf(options.effect),
        )
      : undefined;
    // Announced while still open: a subscriber that throws leaves the CALL
    // unanswered for the caller to answer with a CALLERROR. A CALL is
    // announced once: when the write below throws and the caller answers
    // again, the second answer is not announced.
    if (!this.announcedAnswer) {
      this.announcedAnswer = true;
      this.deps.announce({
        action: this.deps.action,
        messageId: this.deps.messageId,
        ...completion,
      });
    }
    this._state = "answered";
    let reported = false;
    // Without an observer and without an effect nothing listens, and the
    // transport gets no hook at all.
    const onSettled =
      observe || effectSettled
        ? (settlement: Settlement): void => {
            if (reported) return;
            reported = true;
            try {
              effectSettled?.(settlement);
            } finally {
              this.resolveSettled(
                settlement.outcome === "written"
                  ? { delivered: true }
                  : { delivered: false, reason: settlement.outcome },
              );
            }
          }
        : undefined;
    if (this._delayMs > 0) {
      // Decided and announced now, written later. The transport checks the
      // connection generation again when the frame is written, and settles a
      // stale one as a closed socket.
      this.closed();
      const hold = this._delayMs;
      const later = (): void => {
        try {
          write(onSettled);
        } catch (error) {
          this.deps.warn(
            `${this.deps.action} delayed answer not written: ${String(error)}`,
          );
          // `onSettled` runs the effect, once (it exists whenever an effect
          // does).
          onSettled?.({ outcome: "write_failed" } as Settlement);
        }
      };
      if (this.deps.schedule) this.deps.schedule(hold, later);
      else setTimeout(later, hold);
      return this.settled;
    }
    try {
      write(onSettled);
    } catch (error) {
      // Nothing reached the transport, so the CALL is still unanswered: the
      // caller may answer it another way (a CALLERROR for the failure).
      this._state = "open";
      reported = true;
      // An effect registered for this answer will never run: say so.
      effectSettled?.({ outcome: "write_failed" } as Settlement);
      throw error;
    }
    // Closed only once the transport took the answer: a refused write leaves
    // the CALL open, and whoever follows open exchanges still holds it.
    this.closed();
    return this.settled;
  }
}

/** What a raw answer counts as in `incomingCallCompleted`: a CALLERROR when it
 *  is a type 4 array, a CALLRESULT otherwise. */
function completionOfFrame(
  frame: string,
): { outcome: "CallResult" } | { outcome: "CallError"; errorCode: string } {
  try {
    const parsed: unknown = JSON.parse(frame);
    if (Array.isArray(parsed) && parsed[0] === 4) {
      return { outcome: "CallError", errorCode: String(parsed[2] ?? "") };
    }
  } catch {
    // Not JSON: still the answer the test chose.
  }
  return { outcome: "CallResult" };
}
