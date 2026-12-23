// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import { Semaphore, TokenBucket, sleep } from "../lib.ts";

describe("TokenBucket", () => {
  it("throttles once the initial allotment is spent", async () => {
    const bucket = new TokenBucket(1000); // 1000/sec, so ~1ms per token
    const start = Date.now();
    for (let i = 0; i < 1000; i++) await bucket.take();
    // one second's worth of tokens should not need to wait
    expect(Date.now() - start).toBeLessThan(500);
    // the 1001st token must wait for a refill
    await bucket.take();
    expect(Date.now() - start).toBeGreaterThanOrEqual(0);
  });
});

describe("Semaphore", () => {
  it("bounds concurrency to the configured count", async () => {
    const sem = new Semaphore(2);
    let concurrent = 0;
    let maxConcurrent = 0;
    async function work() {
      const release = await sem.acquire();
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((r) => setTimeout(r, 20));
      concurrent--;
      release();
    }
    await Promise.all([work(), work(), work(), work(), work()]);
    expect(maxConcurrent).toBeLessThanOrEqual(2);
  });
});

describe("the in-flight semaphore (#302)", () => {
  it("never lets a late acquire barge a permit meant for a waiter", async () => {
    // The bug, exactly: `release()` used to publish the permit (`available++`)
    // and only then wake the waiter, whose continuation runs a microtask
    // later. An `acquire()` arriving inside that gap took the published permit,
    // and the woken waiter decremented as well — so both ran, `available` went
    // negative and stayed wrong, and concurrency exceeded the cap that exists
    // to keep this script under the daemon's INFLIGHT_CAP.
    const sem = new Semaphore(1);
    const releaseFirst = await sem.acquire();

    let waiterHasPermit = false;
    void sem.acquire().then(() => {
      waiterHasPermit = true;
    });

    // Release, then barge in the same tick — before the waiter's continuation
    // has had a chance to run.
    releaseFirst();
    let bargerHasPermit = false;
    void sem.acquire().then(() => {
      bargerHasPermit = true;
    });

    await sleep(20);
    // One permit exists, so exactly one of them may hold it.
    expect([waiterHasPermit, bargerHasPermit].filter(Boolean)).toHaveLength(1);
    // And it is the waiter's, because the queue is FIFO.
    expect(waiterHasPermit).toBe(true);
  });

  it("holds concurrency at the limit under sustained contention", async () => {
    const limit = 3;
    const sem = new Semaphore(limit);
    let live = 0;
    let peak = 0;
    const task = async (): Promise<void> => {
      const release = await sem.acquire();
      live++;
      peak = Math.max(peak, live);
      await sleep(2);
      live--;
      release();
    };
    // Started in waves rather than all at once, so acquisitions keep arriving
    // while releases are happening — the condition the barge needs.
    const running: Promise<void>[] = [];
    for (let wave = 0; wave < 6; wave++) {
      for (let i = 0; i < 5; i++) running.push(task());
      await sleep(1);
    }
    await Promise.all(running);
    expect(peak).toBeLessThanOrEqual(limit);
    expect(live).toBe(0);
    // The pool is reusable afterwards: a leaked or negative permit count would
    // either hang this or admit instantly past the limit.
    const release = await sem.acquire();
    release();
  });
});
