import { realClock } from "../../shared/clock";
import type { SimClock, TimerHandle } from "../../shared/clock";

/**
 * Callers waiting for an answer the station's own code settles, keyed by
 * message id: the DataTransfer result a script awaits (#348) and an expert
 * call's outcome (#389). The CALL itself is correlated by the ocpp-ts session
 * (lots 5 and 6); these only hand its outcome to whoever asked. Each waiter
 * settles exactly once (answer, CALLERROR, drop, close) and rejects on its own
 * timer if nothing else settles it first. The timer runs on `realClock` unless
 * a `SimClock` getter is given, read when a waiter is registered; the waiter
 * keeps that clock to clear its timer.
 */
export class CallWaiters<T> {
  private readonly _waiters = new Map<
    string,
    {
      resolve: (value: T) => void;
      reject: (error: Error) => void;
      timer: TimerHandle;
      clock: SimClock;
    }
  >();

  constructor(
    private readonly _timeoutMs: number,
    private readonly _timeoutError: (id: string) => Error,
    private readonly _clock: () => SimClock = () => realClock,
  ) {}

  /**
   * Waits for the answer to `id`. An id that already has a waiter is
   * refused: the promise rejects at once, and the first waiter, its timer
   * included, is left as it was.
   */
  register(id: string): Promise<T> {
    if (this._waiters.has(id)) {
      return Promise.reject(
        new Error(`a caller already waits for the answer to "${id}"`),
      );
    }
    return new Promise<T>((resolve, reject) => {
      const clock = this._clock();
      const timer = clock.setTimeout(() => {
        this._waiters.delete(id);
        reject(this._timeoutError(id));
      }, this._timeoutMs);
      this._waiters.set(id, { resolve, reject, timer, clock });
    });
  }

  /** True while a waiter is registered under `id`. */
  has(id: string): boolean {
    return this._waiters.has(id);
  }

  resolve(id: string, value: T): void {
    this.take(id)?.resolve(value);
  }

  reject(id: string, error: Error): void {
    this.take(id)?.reject(error);
  }

  rejectAll(errorFor: (id: string) => Error): void {
    for (const id of [...this._waiters.keys()]) this.reject(id, errorFor(id));
  }

  private take(id: string) {
    const waiter = this._waiters.get(id);
    if (!waiter) return undefined;
    this._waiters.delete(id);
    waiter.clock.clearTimeout(waiter.timer);
    return waiter;
  }
}
