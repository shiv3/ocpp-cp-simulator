import type { RpcClock } from "../platformClock";

interface Timer {
  readonly at: number;
  readonly seq: number;
  readonly fn: () => void;
}

/**
 * An `RpcClock` that only moves when the test says so: no platform timers.
 * Timers fire in due-time order (ties in the order they were armed), and a
 * timer armed while `advance` runs fires in the same call if it falls due
 * within the window.
 */
export class ManualClock implements RpcClock {
  private current = 0;
  private nextHandle = 1;
  private nextSeq = 0;
  private readonly timers = new Map<number, Timer>();

  /** Milliseconds since the clock was made. */
  get now(): number {
    return this.current;
  }

  /** Timers armed and not yet fired or cleared. */
  get pending(): number {
    return this.timers.size;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const handle = this.nextHandle++;
    const delay = Number.isFinite(ms) && ms > 0 ? ms : 0;
    this.timers.set(handle, {
      at: this.current + delay,
      seq: this.nextSeq++,
      fn,
    });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  /** Move time forward by `ms`, firing every timer that falls due. */
  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0)
      throw new RangeError(`advance(${ms}): expected a finite ms >= 0`);
    const target = this.current + ms;
    for (;;) {
      const due = this.nextDue(target);
      if (due === undefined) break;
      const [handle, timer] = due;
      this.timers.delete(handle);
      this.current = timer.at;
      timer.fn();
    }
    this.current = target;
  }

  private nextDue(target: number): [number, Timer] | undefined {
    let best: [number, Timer] | undefined;
    for (const entry of this.timers) {
      const timer = entry[1];
      if (timer.at > target) continue;
      if (
        best === undefined ||
        timer.at < best[1].at ||
        (timer.at === best[1].at && timer.seq < best[1].seq)
      )
        best = entry;
    }
    return best;
  }
}
