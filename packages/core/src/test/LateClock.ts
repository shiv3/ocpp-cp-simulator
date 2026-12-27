import type { SimClock, TimerHandle } from "../cp/shared/clock";

/**
 * Timers of `base` that fire late by an amount drawn from the due instant, at
 * most `maxLateMs`. An interval is armed again when it fires, so it drifts, as
 * the intervals of the platform do.
 */
export class LateClock implements SimClock {
  constructor(
    private readonly base: SimClock,
    private readonly maxLateMs: number,
  ) {}
  now(): number {
    return this.base.now();
  }
  setTimeout(fn: () => void, ms: number): TimerHandle {
    if (!(ms > 0)) return this.base.setTimeout(fn, ms);
    return this.base.setTimeout(fn, ms + this.lateness(this.now() + ms));
  }
  clearTimeout(handle: TimerHandle): void {
    this.base.clearTimeout(handle);
  }
  setInterval(fn: () => void, ms: number): TimerHandle {
    const interval: { link: TimerHandle | null } = { link: null };
    const arm = (): void => {
      interval.link = this.setTimeout(() => {
        arm();
        fn();
      }, ms);
    };
    arm();
    return interval as unknown as TimerHandle;
  }
  clearInterval(handle: TimerHandle): void {
    const { link } = handle as unknown as { link: TimerHandle | null };
    if (link !== null) this.base.clearTimeout(link);
  }
  private lateness(due: number): number {
    const h = Math.imul((due % 0x7fffffff) | 0, 0x9e3779b1) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) % (this.maxLateMs + 1);
  }
}
