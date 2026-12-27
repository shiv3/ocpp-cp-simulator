import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import {
  drainMicrotasks,
  realClock,
  VirtualClock,
  type SimClock,
} from "../../shared/clock";

/**
 * Stepped time (#1622): one simulated clock that moves only when it is told
 * to, for many stations of one process, and a way to move it that returns when
 * everything it provoked has been sent and answered.
 *
 * The stations run on views of one {@link VirtualClock}; their sockets stay
 * real, so a CSMS answers in wall time. An advance therefore does not only fire
 * timers: after each distinct due instant it waits until the stations are
 * quiet, so an answer is processed before the next instant's timers and two
 * runs give the same frames. The wait is bounded by a wall-clock budget.
 */

/** What an advance needs of a station: a slice of {@link ChargePoint}. */
export type SteppedStation = Pick<
  ChargePoint,
  | "id"
  | "isOnline"
  | "isWebSocketConnected"
  | "callsAwaitingAnswer"
  | "onWireFrame"
>;

export interface SteppedAdvance {
  /** Milliseconds of simulated time, 0 or more (0: run what is due now). */
  readonly by?: number;
  /** An absolute instant, epoch ms; never before now. */
  readonly to?: number;
}

export interface SteppedAdvanceOptions {
  /** Wall-clock budget for the whole call. Default {@link DEFAULT_BUDGET_MS}. */
  readonly budgetMs?: number;
  /**
   * Wall-clock window, after the stations look quiet, in which a frame that
   * is still on its way to them (a CALL the CSMS has just written) can arrive.
   * Default 0: one turn of the event loop.
   */
  readonly quietMs?: number;
}

/** A CALL a station sent that has no answer yet. */
export interface SteppedOutstanding {
  readonly cpId: string;
  readonly messageId: string;
  readonly action: string;
  /** Simulated time the CALL was sent at, epoch ms. */
  readonly sentAt: number;
}

export interface SteppedResult {
  /** The clock after the call, epoch ms. */
  readonly now: number;
  /** Timers fired during the call. */
  readonly fired: number;
  /** Frames the stations wrote during the call. */
  readonly sent: number;
  /** Frames the stations read during the call. */
  readonly received: number;
  /** Everything due has run, every CALL is answered, nothing is queued. */
  readonly settled: boolean;
  /** The earliest timer still armed, epoch ms, or `null`. */
  readonly nextDueAt: number | null;
  /** The unanswered CALLs, when `settled` is false. */
  readonly outstanding?: readonly SteppedOutstanding[];
}

export const DEFAULT_BUDGET_MS = 10_000;
export const MAX_BUDGET_MS = 600_000;

interface Sent {
  readonly action: string;
  readonly sentAt: number;
}

export class SteppedTime {
  readonly clock: VirtualClock;
  private readonly stations = new Map<string, SteppedStation>();
  private readonly calls = new Map<string, Map<string, Sent>>();
  private sentFrames = 0;
  private receivedFrames = 0;
  private activity = 0;
  private wake: (() => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(start: number) {
    this.clock = new VirtualClock({ start });
  }

  now(): number {
    return this.clock.now();
  }

  nextDueAt(): number | null {
    return this.clock.nextDueAt();
  }

  get pendingTimers(): number {
    return this.clock.pending;
  }

  /** The clock a station of this process is built with; its timers are owned by `cpId`. */
  clockFor(cpId: string): SimClock {
    return this.clock.scoped(cpId);
  }

  /** Track a station's frames for the quiet check. Returns the way to stop. */
  attach(station: SteppedStation): () => void {
    const id = station.id;
    this.stations.set(id, station);
    const calls = new Map<string, Sent>();
    this.calls.set(id, calls);
    const off = station.onWireFrame((direction, raw) => {
      this.activity++;
      if (direction === "sent") this.sentFrames++;
      else this.receivedFrames++;
      const head = frameHead(raw);
      if (head !== null) {
        if (direction === "sent" && head.type === 2) {
          calls.set(head.id, { action: head.action, sentAt: this.clock.now() });
        } else if (direction === "received" && head.type !== 2) {
          calls.delete(head.id);
        }
      }
      this.notify();
    });
    return () => {
      off();
      if (this.stations.get(id) === station) this.stations.delete(id);
      this.calls.delete(id);
      this.notify();
    };
  }

  /** Run what is due now and wait for quiet, without moving time. */
  settle(options: SteppedAdvanceOptions = {}): Promise<SteppedResult> {
    return this.advance({ by: 0 }, options);
  }

  /**
   * Move time to the target (or by the amount) and return when it is reached
   * and the stations are quiet, or the budget is spent. Calls are serialised.
   * A target before now is a `RangeError`.
   */
  advance(
    step: SteppedAdvance,
    options: SteppedAdvanceOptions = {},
  ): Promise<SteppedResult> {
    const run = (): Promise<SteppedResult> => this.run(step, options);
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private async run(
    step: SteppedAdvance,
    options: SteppedAdvanceOptions,
  ): Promise<SteppedResult> {
    const target = targetOf(step, this.clock.now());
    const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    const deadline = realClock.now() + budgetMs;
    const quietMs = options.quietMs ?? 0;
    const fired0 = this.clock.fired;
    const sent0 = this.sentFrames;
    const received0 = this.receivedFrames;

    let settled = await this.quiet(deadline, quietMs);
    while (settled) {
      const next = this.clock.nextDueAt();
      if (next === null || next > target) break;
      await this.clock.advanceTo(next);
      settled = await this.quiet(deadline, quietMs);
    }
    if (settled && this.clock.now() < target) {
      await this.clock.advanceTo(target);
      settled = await this.quiet(deadline, quietMs);
    }
    return {
      now: this.clock.now(),
      fired: this.clock.fired - fired0,
      sent: this.sentFrames - sent0,
      received: this.receivedFrames - received0,
      settled,
      nextDueAt: this.clock.nextDueAt(),
      ...(settled ? {} : { outstanding: this.outstanding() }),
    };
  }

  /** True when the stations are quiet at the current instant, false at the budget. */
  private async quiet(deadline: number, quietMs: number): Promise<boolean> {
    for (;;) {
      if (realClock.now() >= deadline) return false;
      // Timers due at this very instant, and what they set off.
      await this.clock.advanceTo(this.clock.now());
      if (this.outstanding().length > 0) {
        await this.waitForFrame(deadline);
        continue;
      }
      const seen = this.activity;
      await this.hop(quietMs);
      if (seen === this.activity && !this.dueNow()) return true;
    }
  }

  private dueNow(): boolean {
    const next = this.clock.nextDueAt();
    return next !== null && next <= this.clock.now();
  }

  /** The CALLs a connected station sent that are still waiting for an answer. */
  outstanding(): SteppedOutstanding[] {
    const out: SteppedOutstanding[] = [];
    for (const [cpId, station] of this.stations) {
      if (!station.isOnline()) {
        // Mid-handshake: the open event is not a frame, so name it.
        if (station.isWebSocketConnected) {
          out.push({
            cpId,
            messageId: "",
            action: "(connecting)",
            sentAt: this.clock.now(),
          });
        }
        continue;
      }
      const known = this.calls.get(cpId);
      for (const messageId of station.callsAwaitingAnswer) {
        const call = known?.get(messageId);
        out.push({
          cpId,
          messageId,
          action: call?.action ?? "",
          sentAt: call?.sentAt ?? this.clock.now(),
        });
      }
    }
    return out;
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  private waitForFrame(deadline: number): Promise<void> {
    return new Promise<void>((resolve) => {
      // A socket opening is not a frame, so look again soon.
      const left = Math.max(1, Math.min(5, deadline - realClock.now()));
      const timer = realClock.setTimeout(() => done(), left);
      const done = (): void => {
        realClock.clearTimeout(timer);
        if (this.wake === done) this.wake = null;
        resolve();
      };
      this.wake = done;
    });
  }

  private async hop(quietMs: number): Promise<void> {
    await drainMicrotasks();
    if (quietMs > 0) {
      await new Promise<void>((resolve) => {
        realClock.setTimeout(resolve, quietMs);
      });
    }
  }
}

function targetOf(step: SteppedAdvance, now: number): number {
  const { by, to } = step;
  if ((by === undefined) === (to === undefined)) {
    throw new RangeError("give exactly one of by and to");
  }
  const target = by !== undefined ? now + by : (to as number);
  if (!Number.isFinite(target)) {
    throw new RangeError(`the target must be a finite time, got ${target}`);
  }
  if (by !== undefined && by < 0) {
    throw new RangeError(`by must be 0 or more, got ${by}`);
  }
  if (target < now) {
    throw new RangeError(
      `the target ${new Date(target).toISOString()} is before the clock's time ${new Date(now).toISOString()}`,
    );
  }
  return target;
}

/** The type, id and (for a CALL) action of an OCPP-J frame, or null. */
function frameHead(
  raw: string,
): { type: number; id: string; action: string } | null {
  if (raw.charCodeAt(0) !== 91 /* [ */) return null;
  try {
    const frame: unknown = JSON.parse(raw);
    if (!Array.isArray(frame) || typeof frame[1] !== "string") return null;
    const type = frame[0];
    if (type !== 2 && type !== 3 && type !== 4) return null;
    return {
      type,
      id: frame[1],
      action: type === 2 && typeof frame[2] === "string" ? frame[2] : "",
    };
  } catch {
    return null;
  }
}

/** A stepped clock of its own, for stations built in this process. */
export function createSteppedTime(
  options: { start?: number } = {},
): SteppedTime {
  return new SteppedTime(options.start ?? realClock.now());
}
