/**
 * TranscriptBuffer.ts -- captures the OCPP wire transcript of one scenario
 * run (#179 Phase 2b) by subscribing to a ChargePoint's Logger for its
 * WebSocket-typed log entries and parsing each into a {@link Frame} (see
 * ocpp.ts). ScenarioAssertions.evaluateAssertions evaluates a scenario's
 * declared assertions against `frames` once the run ends.
 */

import { LogType } from "../../shared/Logger";
import type { Logger, LogEntry } from "../../shared/Logger";
import {
  RealClock,
  realClock,
  ScaledClock,
  type SimClock,
} from "../../shared/clock";
import { parseFrameMessage, type Frame } from "./ocpp";
import {
  parseRawFrameOutcome,
  type RawFrameOutcomeRecord,
} from "./rawFrameOutcome";

/**
 * A captured {@link Frame} plus its position in this buffer's capture
 * order. `Frame` is a discriminated union (CallFrame | CallResultFrame |
 * CallErrorFrame), so this is a type intersection rather than an
 * `interface extends` -- TypeScript interfaces cannot extend a union type.
 */
export type TranscriptFrame = Frame & { seq: number };

/**
 * Subscribes to a Logger's WebSocket log entries for the lifetime of one
 * scenario run and accumulates every Sent:/Received: frame it can parse,
 * in capture order. Non-frame WebSocket log entries (connection status,
 * parse-error warnings, ...) are silently skipped -- parseFrameMessage
 * returns null for them.
 */
export class TranscriptBuffer {
  private readonly _logger: Logger;
  private readonly _frames: TranscriptFrame[] = [];
  private readonly _rawOutcomes: RawFrameOutcomeRecord[] = [];
  private _seq = 0;
  private _unsubscribe: (() => void) | null = null;
  private _unsubscribeScenario: (() => void) | null = null;

  /**
   * `clock` is the charge point's clock. Unless it is the platform clock each
   * frame also carries the capture time assertions on timing read (`at`):
   * station time on a virtual clock, wall time on a scaled one (the CSMS
   * answers in wall time, and the log timestamp is station time there).
   */
  constructor(
    logger: Logger,
    private readonly _clock?: SimClock,
  ) {
    this._logger = logger;
  }

  /**
   * Subscribes to the logger's WebSocket-typed log stream. Idempotent --
   * calling start() while already started is a no-op (won't double
   * subscribe and double-count frames).
   */
  start(): void {
    if (this._unsubscribe) return;
    // Logger.on returns its own unsubscribe closure (wraps
    // emitter.off(event, listener) internally), so capturing that is the
    // cleanest way to unsubscribe cleanly in stop() without holding a
    // separate reference to the listener function ourselves.
    this._unsubscribe = this._logger.on(
      `log.${LogType.WEBSOCKET}`,
      (entry: LogEntry) => {
        const frame = parseFrameMessage(
          entry.message,
          entry.timestamp.toISOString(),
        );
        if (frame) {
          const at = this.timingTime();
          this._frames.push({
            ...frame,
            ...(at === undefined ? {} : { at }),
            seq: this._seq,
          });
          this._seq += 1;
        }
      },
    );
    // #1169: what `rawFrame` nodes saw leaves no frame (a closed socket,
    // silence), so each writes its outcome as a scenario log line.
    this._unsubscribeScenario = this._logger.on(
      `log.${LogType.SCENARIO}`,
      (entry: LogEntry) => {
        const record = parseRawFrameOutcome(entry.message);
        if (record) this._rawOutcomes.push(record);
      },
    );
  }

  /** `at` of a frame captured now; undefined on the platform clock, where the
   *  log timestamp says the same. */
  private timingTime(): number | undefined {
    const clock = this._clock;
    if (!clock || clock instanceof RealClock) return undefined;
    return clock instanceof ScaledClock ? realClock.now() : clock.now();
  }

  /** Unsubscribes from the logger. Safe to call multiple times, or before
   *  start() has ever been called. */
  stop(): void {
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
    if (this._unsubscribeScenario) {
      this._unsubscribeScenario();
      this._unsubscribeScenario = null;
    }
  }

  /** The outcomes `rawFrame` nodes recorded during the run, in order. */
  get rawFrameOutcomes(): readonly RawFrameOutcomeRecord[] {
    return this._rawOutcomes;
  }

  /** Captured frames, in capture order. */
  get frames(): readonly Frame[] {
    return this._frames;
  }
}
