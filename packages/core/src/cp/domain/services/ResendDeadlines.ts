import type { StationTimers } from "./StationTimers";

/**
 * The resends of a transport that wait out their retry interval, as
 * deadlines of {@link StationTimers}: the name and the time it is due are the
 * station's timer state, the message waiting is held here under the name's
 * key. A resend is a new transmission of a message the station still holds,
 * so only the deadline is state; what is waiting is not stored, as before.
 */
export class ResendDeadlines<E> {
  private readonly waiting = new Map<string, E>();
  private seq = 0;

  /** `kind` names the deadlines of this transport (`kind:key`). `onDue` runs
   *  when one falls due, after the entry has left the waiting list. */
  constructor(
    private readonly timers: StationTimers,
    private readonly kind: string,
    onDue: (entry: E) => void,
  ) {
    timers.register(kind, (key) => {
      const entry = this.waiting.get(key);
      if (entry === undefined) return;
      this.waiting.delete(key);
      onDue(entry);
    });
  }

  /** Wait `delayMs`, then run `onDue` for `entry`. Returns the key. */
  arm(entry: E, delayMs: number): string {
    const key = String(++this.seq);
    this.waiting.set(key, entry);
    this.timers.arm(`${this.kind}:${key}`, delayMs, { unref: true });
    return key;
  }

  /** Stop waiting for `key`. */
  cancel(key: string): void {
    this.waiting.delete(key);
    this.timers.cancel(`${this.kind}:${key}`);
  }

  /** Everything waiting, in the order it was armed in. */
  entries(): [string, E][] {
    return [...this.waiting];
  }

  get size(): number {
    return this.waiting.size;
  }

  values(): E[] {
    return [...this.waiting.values()];
  }

  /** Stop waiting for all of it. */
  clear(): void {
    for (const key of [...this.waiting.keys()]) this.cancel(key);
  }
}
