import {
  clockOf,
  unrefTimerHandle,
  type SimClock,
  type TimerHandle,
} from "../../shared/clock";
import {
  clearDeadline,
  initialTimers,
  nextPeriodicDue,
  setDeadline,
  timerNames,
  type TimersState,
} from "../../../station-kernel/timers";
import { StationState } from "./StationState";

/**
 * The one owner of a station's timers (docs/analyses/station-core.md, slice
 * `timers`). What is armed is state, a name and the time it is due
 * ({@link TimersState}, plain JSON, the `timers` slice of the station's
 * {@link StationState}, absent until something is first armed); this class
 * holds no copy of it. It arms the station's own clock
 * for each of them and runs the handler registered for the kind of the name
 * when it falls due.
 *
 * A name is `kind` or `kind:key`. Handlers are registered by kind, so a
 * deadline is data and the code that runs for it is not.
 *
 * Every deadline is its own timer of the clock, so a deadline fires among the
 * station's other timers in the order it was armed in, as a timer set by the
 * code itself did. `dispose()` drops them all: no timer outlives its station.
 */
export class StationTimers {
  private readonly handles = new Map<string, TimerHandle>();
  private readonly handlers = new Map<string, (key: string) => void>();
  private disposed = false;

  constructor(
    private readonly clock: SimClock,
    /** The state the deadlines live in; owners of other slices that arm timers
     *  of their own (external limits) reach the same state through it. */
    readonly station: StationState = new StationState(),
  ) {}

  private get state(): TimersState {
    return this.station.get("timers") ?? initialTimers();
  }

  private set state(next: TimersState) {
    this.station.put("timers", isInitial(next) ? undefined : next);
  }

  /**
   * Run `handler` with the key (`""` for a bare kind) when a deadline falls
   * due. `kindOrName` is a kind, for every name of it, or a whole name: the
   * handler of a whole name wins, so objects that each own one name (a
   * connector's meter) register their own.
   */
  register(kindOrName: string, handler: (key: string) => void): void {
    this.handlers.set(kindOrName, handler);
  }

  /**
   * Arm `name` to fall due in `delayMs`. A name already armed moves. With
   * `unref`, a pending deadline does not keep the process alive.
   */
  arm(name: string, delayMs: number, options: { unref?: boolean } = {}): void {
    this.schedule(name, this.clock.now() + delayMs, undefined, options.unref);
  }

  /**
   * Arm `name` to fall due every `periodMs`. It is armed again before its
   * handler runs, as an interval of the clock is, so the handler can cancel
   * it and the next deadline is ordered among the others as that interval's
   * was. The next deadline is one period after the one that fell due, not
   * after the moment the callback ran, so a late callback does not shift the
   * later ones; periods missed altogether are skipped (`nextPeriodicDue`).
   * The period is part of the deadline, so the state alone says what is armed.
   */
  armEvery(name: string, periodMs: number): void {
    this.schedule(name, this.clock.now() + periodMs, periodMs);
  }

  /**
   * Move the next deadline of `name`, armed every `periodMs`, to `dueAt`; the
   * later ones follow on that phase. Nothing happens when it is not armed, or
   * armed with another period.
   */
  moveEvery(name: string, dueAt: number, periodMs: number): void {
    if (this.state.deadlines[name]?.periodMs !== periodMs) return;
    this.schedule(name, dueAt, periodMs);
  }

  private schedule(
    name: string,
    dueAt: number,
    periodMs?: number,
    unref = false,
  ): void {
    if (this.disposed) return;
    this.cancel(name);
    this.state = setDeadline(this.state, name, dueAt, periodMs);
    const handle = this.clock.setTimeout(
      () => this.fire(name),
      Math.max(0, dueAt - this.clock.now()),
    );
    if (unref) unrefTimerHandle(handle);
    this.handles.set(name, handle);
  }

  /** Disarm `name`. Returns whether it was armed. */
  cancel(name: string): boolean {
    const handle = this.handles.get(name);
    if (handle === undefined) return false;
    this.clock.clearTimeout(handle);
    this.handles.delete(name);
    this.state = clearDeadline(this.state, name);
    return true;
  }

  /** Disarm every name of `kind`. */
  cancelKind(kind: string): void {
    for (const name of [...this.handles.keys()]) {
      if (kindOf(name) === kind) this.cancel(name);
    }
  }

  isArmed(name: string): boolean {
    return this.handles.has(name);
  }

  /** The deadlines as they are now. */
  snapshot(): TimersState {
    return this.state;
  }

  /** Armed names in firing order. */
  armed(): string[] {
    return timerNames(this.state);
  }

  /** Drop every timer; later `arm` calls do nothing. */
  dispose(): void {
    this.disposed = true;
    for (const handle of this.handles.values()) this.clock.clearTimeout(handle);
    this.handles.clear();
    this.state = initialTimers();
  }

  private fire(name: string): void {
    const due = this.state.deadlines[name];
    this.handles.delete(name);
    this.state = clearDeadline(this.state, name);
    if (due?.periodMs !== undefined) {
      this.schedule(
        name,
        nextPeriodicDue(due.dueAt, due.periodMs, this.clock.now()),
        due.periodMs,
      );
    }
    const handler = this.handlers.get(name) ?? this.handlers.get(kindOf(name));
    handler?.(name.slice(kindOf(name).length + 1));
  }
}

function isInitial(state: TimersState): boolean {
  return state.nextSeq === 0 && Object.keys(state.deadlines).length === 0;
}

function kindOf(name: string): string {
  const i = name.indexOf(":");
  return i < 0 ? name : name.slice(0, i);
}

const standIns = new WeakMap<object, StationTimers>();

/**
 * The timers of a charge point, or one of their own for a stand-in that
 * carries none (a partial test double), on the clock the stand-in has.
 */
export function timersOf(owner: {
  readonly clock?: SimClock;
  readonly timers?: StationTimers;
}): StationTimers {
  if (owner.timers) return owner.timers;
  let timers = standIns.get(owner);
  if (!timers) {
    timers = new StationTimers(clockOf(owner));
    standIns.set(owner, timers);
  }
  return timers;
}
