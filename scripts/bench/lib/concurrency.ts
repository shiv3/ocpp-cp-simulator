// ---------------------------------------------------------------------------
// Small concurrency helpers shared by the orchestrator.
// ---------------------------------------------------------------------------

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Simple token bucket: `ratePerSec` tokens/second, refilled continuously,
 *  capped at `ratePerSec` (no burst beyond one second's worth). Used to keep
 *  this script's own control-plane RPC traffic under the daemon's per-socket
 *  `RPC_RATE_PER_SEC` (`packages/contracts/src/limits.ts`), which bounds how fast the
 *  bench can arm CPs, not the OCPP traffic being measured. */
export class TokenBucket {
  private tokens: number;
  private last = Date.now();
  constructor(private readonly ratePerSec: number) {
    this.tokens = ratePerSec;
  }
  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      const elapsed = (now - this.last) / 1000;
      this.tokens = Math.min(
        this.ratePerSec,
        this.tokens + elapsed * this.ratePerSec,
      );
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.max(1, 1000 / this.ratePerSec));
    }
  }
}

/** Counting semaphore bounding concurrent in-flight work, so this script
 *  stays under the daemon's per-socket `INFLIGHT_CAP`. */
/**
 * A counting semaphore that **hands a released permit straight to the next
 * waiter** instead of publishing it as available.
 *
 * The difference is not cosmetic. Publishing first — `available++`, then wake
 * a waiter — leaves the permit visible for the whole gap between the wake-up
 * and the waiter's continuation actually running, which is a microtask away.
 * An `acquire()` arriving inside that gap took the permit, and the woken
 * waiter then decremented as well, so both ran: concurrency exceeded the
 * limit, `available` went negative, and it stayed wrong for the rest of the
 * run. That defeated the whole point of the cap — staying under the daemon's
 * `INFLIGHT_CAP` — and did so exactly under the contention this benchmark
 * exists to create, where late-arriving acquisitions are the norm.
 *
 * With the hand-off there is no gap: a permit either belongs to a running
 * holder or to a specific woken waiter, and a barging `acquire()` sees
 * `available === 0` and queues behind it. That also makes the queue FIFO,
 * which the publishing version silently was not.
 */
export class Semaphore {
  private available: number;
  private readonly waiters: Array<() => void> = [];
  constructor(count: number) {
    this.available = count;
  }
  async acquire(): Promise<() => void> {
    if (this.available > 0) {
      this.available--;
      return () => this.release();
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    // Deliberately no decrement: `release()` transferred the permit rather
    // than publishing it, so it was never added back in the first place.
    return () => this.release();
  }
  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      // Straight to the waiter; `available` never rises, so nothing can barge.
      next();
      return;
    }
    this.available++;
  }
}
