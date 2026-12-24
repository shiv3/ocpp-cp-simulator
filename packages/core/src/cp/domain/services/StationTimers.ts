import type { SimClock, TimerHandle } from "../../shared/clock";
import {
  clearDeadline,
  initialTimers,
  setDeadline,
  timerNames,
  type TimersState,
} from "../../../station-kernel/timers";

/**
 * The one owner of a station's timers (docs/analyses/station-core.md, slice
 * `timers`). What is armed is state, a name and the time it is due
 * ({@link TimersState}, plain JSON); this class arms the station's own clock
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
  private state: TimersState = initialTimers();
  private readonly handles = new Map<string, TimerHandle>();
  private readonly handlers = new Map<string, (key: string) => void>();
  /** Names that arm themselves again when they fire, and their period. */
  private readonly periods = new Map<string, number>();
  private disposed = false;

  constructor(private readonly clock: SimClock) {}

  /**
   * Run `handler` with the key (`""` for a bare kind) when a deadline falls
   * due. `kindOrName` is a kind, for every name of it, or a whole name: the
   * handler of a whole name wins, so objects that each own one name (a
   * connector's meter) register their own.
   */
  register(kindOrName: string, handler: (key: string) => void): void {
    this.handlers.set(kindOrName, handler);
  }

  /** Arm `name` to fall due in `delayMs`. A name already armed moves. */
  arm(name: string, delayMs: number): void {
    this.periods.delete(name);
    this.schedule(name, delayMs);
  }

  /**
   * Arm `name` to fall due every `periodMs`. It is armed again before its
   * handler runs, as an interval of the clock is, so the handler can cancel
   * it and the next deadline is ordered among the others as that interval's
   * was.
   */
  armEvery(name: string, periodMs: number): void {
    if (this.disposed) return;
    this.schedule(name, periodMs);
    this.periods.set(name, periodMs);
  }

  private schedule(name: string, delayMs: number): void {
    if (this.disposed) return;
    this.cancelDeadline(name);
    this.state = setDeadline(this.state, name, this.clock.now() + delayMs);
    this.handles.set(
      name,
      this.clock.setTimeout(() => this.fire(name), delayMs),
    );
  }

  /** Disarm `name`. Returns whether it was armed. */
  cancel(name: string): boolean {
    this.periods.delete(name);
    return this.cancelDeadline(name);
  }

  private cancelDeadline(name: string): boolean {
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
    this.periods.clear();
    this.state = initialTimers();
  }

  private fire(name: string): void {
    this.handles.delete(name);
    this.state = clearDeadline(this.state, name);
    const period = this.periods.get(name);
    if (period !== undefined) this.schedule(name, period);
    const handler = this.handlers.get(name) ?? this.handlers.get(kindOf(name));
    handler?.(name.slice(kindOf(name).length + 1));
  }
}

function kindOf(name: string): string {
  const i = name.indexOf(":");
  return i < 0 ? name : name.slice(0, i);
}
