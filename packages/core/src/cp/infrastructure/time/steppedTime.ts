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
> & {
  /** Tells when the station decided what becomes of a CALL it received. */
  readonly events?: Pick<ChargePoint["events"], "on">;
};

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
   * Default 0: one turn of the event loop. Bounded by the budget.
   */
  readonly quietMs?: number;
  /**
   * How many calls, in a row, may spend their budget waiting for the same
   * CALL or handshake before it is given up (default {@link GIVE_UP_AFTER}).
   */
  readonly giveUpAfter?: number;
  /**
   * Stations whose answers are not waited for at all (a line that goes silent
   * on purpose): time moves on whatever they have outstanding, so no
   * wall-clock budget decides when. They are still listed in `outstanding`.
   */
  readonly ignoreUnanswered?: readonly string[];
}

/** What a station is still busy with. */
export interface SteppedOutstanding {
  readonly cpId: string;
  /** `outbound`: a CALL the station sent; `inbound`: a CALL it received and has not decided how to answer; `connect`: a handshake. */
  readonly direction: "outbound" | "inbound" | "connect";
  readonly messageId: string;
  readonly action: string;
  /** Simulated time it began at, epoch ms. */
  readonly since: number;
  /** Named in `ignoreUnanswered`: not waited for. */
  readonly ignored: boolean;
  /** Given up: later advances no longer wait for it (nor for the station's other work) until it is answered, times out or the station disconnects. */
  readonly gaveUp: boolean;
}

export interface SteppedResult {
  /** The clock after the call, epoch ms. Where the call stopped when `settled` is false. */
  readonly now: number;
  /** Timers fired during the call. */
  readonly fired: number;
  /** Frames the stations wrote during the call. */
  readonly sent: number;
  /** Frames the stations read during the call. */
  readonly received: number;
  /**
   * The call reached its target and nothing it waits for is outstanding: every
   * CALL (both ways) of every station that is not given up is answered and no
   * station is mid-handshake. A given-up station does not make a call
   * unsettled; it is listed in `outstanding`. Stations in `ignoreUnanswered`
   * count the same way: `settled` is true when only ignored ones remain.
   */
  readonly settled: boolean;
  /** The earliest timer still armed, epoch ms, or `null`. */
  readonly nextDueAt: number | null;
  /** Everything still outstanding, given-up items marked; absent when empty. */
  readonly outstanding?: readonly SteppedOutstanding[];
}

export const DEFAULT_BUDGET_MS = 10_000;
export const MAX_BUDGET_MS = 600_000;
/**
 * A CALL or handshake that held this many calls to their whole budget is given
 * up: a slow CSMS gets a second window (so a repeated advance continues where
 * the first stopped, with the same frames), a dead one stops costing budgets.
 */
export const GIVE_UP_AFTER = 2;

interface Tracked {
  readonly action: string;
  readonly since: number;
}

interface Entry extends SteppedOutstanding {
  readonly key: string;
}

export class SteppedTime {
  readonly clock: VirtualClock;
  private readonly stations = new Map<string, SteppedStation>();
  /** Undecided inbound CALLs per station, by message id. */
  private readonly inbound = new Map<string, Map<string, Tracked>>();
  /** Sent CALLs' actions and times per station, by message id. */
  private readonly outbound = new Map<string, Map<string, Tracked>>();
  private readonly connecting = new Map<string, number>();
  /**
   * The stations that may be busy: those a timer fired for or a frame moved on
   * since they were last found idle. Only these are looked at after an
   * instant, so its cost follows the stations that did something, not all of
   * them. Work a caller starts between two timers (a `connect`) is found by
   * the look at every station that begins and ends an advance.
   */
  private readonly active = new Set<string>();
  /** Budgets each outstanding item has used up, by key. */
  private readonly strikes = new Map<string, number>();
  private readonly listening = new WeakMap<SteppedStation, () => void>();
  private giveUpAfter = GIVE_UP_AFTER;
  private ignored: ReadonlySet<string> = new Set();
  private sentFrames = 0;
  private receivedFrames = 0;
  private activity = 0;
  private wake: (() => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(start: number) {
    this.clock = new VirtualClock({ start });
    this.clock.onFire = (cpId) => {
      if (this.stations.has(cpId)) this.active.add(cpId);
    };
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

  /** Track a station's frames for the quiet check. Returns the way to stop.
   *  Again for the same station: it takes its id back from a newer one. */
  attach(station: SteppedStation): () => void {
    const id = station.id;
    this.listening.get(station)?.();
    this.stations.set(id, station);
    this.active.add(id);
    const inbound = new Map<string, Tracked>();
    const outbound = new Map<string, Tracked>();
    this.inbound.set(id, inbound);
    this.outbound.set(id, outbound);
    const off = station.onWireFrame((direction, raw) => {
      this.activity++;
      if (this.stations.get(id) === station) this.active.add(id);
      if (direction === "sent") this.sentFrames++;
      else this.receivedFrames++;
      const head = frameHead(raw);
      if (head !== null) {
        const at = this.clock.now();
        if (direction === "sent") {
          if (head.type === 2) {
            outbound.set(head.id, { action: head.action, since: at });
          } else {
            inbound.delete(head.id);
          }
        } else if (head.type === 2) {
          inbound.set(head.id, { action: head.action, since: at });
        } else {
          outbound.delete(head.id);
        }
      }
      this.notify();
    });
    // Decided is settled: a CALL left unanswered on purpose gets no frame, and
    // an answer held back goes out by a timer of this clock.
    const offDecided = station.events?.on(
      "incomingCallCompleted",
      ({ messageId }) => {
        if (inbound.delete(messageId ?? "")) this.notify();
      },
    );
    const stopListening = (): void => {
      off();
      offDecided?.();
    };
    this.listening.set(station, stopListening);
    return () => {
      stopListening();
      // A newer station under the same id owns the entries now.
      if (this.stations.get(id) === station) {
        this.stations.delete(id);
        this.inbound.delete(id);
        this.outbound.delete(id);
        this.connecting.delete(id);
        this.active.delete(id);
      }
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
    const quietMs = Math.min(options.quietMs ?? 0, budgetMs);
    this.giveUpAfter = options.giveUpAfter ?? GIVE_UP_AFTER;
    this.ignored = new Set(options.ignoreUnanswered ?? []);
    const fired0 = this.clock.fired;
    const sent0 = this.sentFrames;
    const received0 = this.receivedFrames;

    this.lookAtAll();
    let settled = await this.quiet(deadline, quietMs);
    const began = this.clock.now();
    while (settled) {
      const next = this.clock.nextDueAt();
      if (next === null || next > target) break;
      await this.clock.advanceTo(next);
      settled = await this.quiet(deadline, quietMs);
    }
    if (settled && began < target) {
      await this.clock.advanceTo(target);
      this.lookAtAll();
      settled = await this.quiet(deadline, quietMs);
    }
    this.lookAtAll();
    const left = this.entries();
    return {
      now: this.clock.now(),
      fired: this.clock.fired - fired0,
      sent: this.sentFrames - sent0,
      received: this.receivedFrames - received0,
      settled,
      nextDueAt: this.clock.nextDueAt(),
      ...(left.length > 0 ? { outstanding: left.map(publicEntry) } : {}),
    };
  }

  /** True when the stations are quiet at the current instant, false at the budget. */
  private async quiet(deadline: number, quietMs: number): Promise<boolean> {
    for (;;) {
      if (realClock.now() >= deadline) {
        // The budget went to what is waited for: one strike each.
        for (const e of this.waitable()) {
          this.strikes.set(e.key, (this.strikes.get(e.key) ?? 0) + 1);
        }
        return false;
      }
      // Timers due at this very instant, and what they set off.
      await this.clock.advanceTo(this.clock.now());
      if (this.waitable().length > 0) {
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

  private lookAtAll(): void {
    // Emptied first, so that the order is the one the stations came in.
    this.active.clear();
    for (const cpId of this.stations.keys()) this.active.add(cpId);
  }

  /** Everything the active stations are busy with; the idle ones among them
   *  stop being active, and strikes of resolved items are dropped. */
  private entries(): Entry[] {
    const out: Entry[] = [];
    for (const cpId of this.active) {
      const station = this.stations.get(cpId)!;
      const before = out.length;
      this.addEntries(cpId, station, out);
      if (out.length === before) this.active.delete(cpId);
    }
    if (this.strikes.size > 0) {
      const keys = new Set(out.map((e) => e.key));
      for (const key of this.strikes.keys()) {
        if (!keys.has(key)) this.strikes.delete(key);
      }
    }
    return out;
  }

  /**
   * Forget CALLs the station no longer awaits. Only an answer used to delete
   * them, so a CALL that never got one (a line silent for hours, a message
   * dropped from the queue) stayed in the map for ever. A message sent again
   * under the same id is recorded again by its sent frame. Entries from this
   * very instant are kept: the station may not list a frame it just wrote yet.
   */
  private pruneOutbound(cpId: string, station: SteppedStation): void {
    const known = this.outbound.get(cpId);
    if (!known || known.size === 0) return;
    const awaiting = new Set(station.callsAwaitingAnswer);
    const now = this.clock.now();
    for (const [messageId, call] of known) {
      if (!awaiting.has(messageId) && call.since < now) known.delete(messageId);
    }
  }

  private addEntries(
    cpId: string,
    station: SteppedStation,
    out: Entry[],
  ): void {
    this.pruneOutbound(cpId, station);
    if (!station.isOnline()) {
      this.inbound.get(cpId)?.clear();
      if (station.isWebSocketConnected) {
        // Mid-handshake: the open event is not a frame, so name it.
        const since = this.connecting.get(cpId) ?? this.clock.now();
        this.connecting.set(cpId, since);
        out.push(this.entry(cpId, "connect", "", "(connecting)", since));
      } else {
        this.connecting.delete(cpId);
      }
      return;
    }
    this.connecting.delete(cpId);
    const known = this.outbound.get(cpId);
    for (const messageId of station.callsAwaitingAnswer) {
      const call = known?.get(messageId);
      out.push(
        this.entry(
          cpId,
          "outbound",
          messageId,
          call?.action ?? "",
          call?.since ?? this.clock.now(),
        ),
      );
    }
    for (const [messageId, call] of this.inbound.get(cpId) ?? []) {
      out.push(this.entry(cpId, "inbound", messageId, call.action, call.since));
    }
  }

  private entry(
    cpId: string,
    direction: SteppedOutstanding["direction"],
    messageId: string,
    action: string,
    since: number,
  ): Entry {
    const key = `${cpId}|${direction}|${messageId}`;
    return {
      key,
      cpId,
      direction,
      messageId,
      action,
      since,
      ignored: this.ignored.has(cpId),
      gaveUp: (this.strikes.get(key) ?? 0) >= this.giveUpAfter,
    };
  }

  /** What a call waits for: outstanding work of stations with nothing given up. */
  private waitable(): Entry[] {
    const all = this.entries();
    const blocked = new Set(all.filter((e) => e.gaveUp).map((e) => e.cpId));
    return all.filter((e) => !blocked.has(e.cpId) && !e.ignored);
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

function publicEntry(e: Entry): SteppedOutstanding {
  const { key: _key, ...rest } = e;
  return rest;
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
