// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import { BOOT_COALESCE_MS, HeartbeatOverride } from "../lib.ts";

describe("HeartbeatOverride", () => {
  /** A hand-settled `apply` and a hand-fired coalescing window, so the tests
   *  control the ordering the races depend on rather than hoping the scheduler
   *  produces it. */
  function harness(owns: (cpId: string) => boolean = () => true): {
    override: HeartbeatOverride;
    calls: string[];
    /** Fire the pending coalescing window, if one is armed. */
    flush: () => void;
    /** Whether a window is currently armed. */
    armed: () => boolean;
    settle: (index: number) => void;
    fail: (index: number) => void;
  } {
    const calls: string[] = [];
    const resolvers: Array<{ ok: () => void; no: () => void }> = [];
    let scheduled: (() => void) | null = null;
    const override = new HeartbeatOverride({
      owns,
      apply: (cpId) => {
        calls.push(cpId);
        return new Promise<void>((resolve, reject) => {
          resolvers.push({ ok: resolve, no: () => reject(new Error("rpc")) });
        });
      },
      scheduleFlush: (flush) => {
        scheduled = flush;
        return () => {
          scheduled = null;
        };
      },
    });
    return {
      override,
      calls,
      armed: () => scheduled !== null,
      flush: () => {
        const run = scheduled;
        scheduled = null;
        run?.();
      },
      settle: (index) => resolvers[index]!.ok(),
      fail: (index) => resolvers[index]!.no(),
    };
  }

  it("collapses two events for one charge point into one RPC", () => {
    // A repeated event for one charge point inside one window must not
    // become a second RPC: both are covered by a single RPC issued after
    // them, because each was emitted in the same synchronous frame as its
    // `startHeartbeat(csmsInterval)`.
    const h = harness();
    h.override.noteBootAccepted("cp-1");
    h.override.noteBootAccepted("cp-1");
    expect(h.calls).toEqual([]);
    h.flush();
    expect(h.calls).toEqual(["cp-1"]);
    // And the run can say what that cost: two events in, one RPC out.
    expect(h.override.bootsObserved()).toBe(2);
    expect(h.override.rpcsIssued()).toBe(1);
  });

  it("arms one window for a whole reconnect wave, not one per charge point", () => {
    // A wave at the knee is the case this exists for. One timer, one flush,
    // one RPC per charge point — not a timer per charge point all firing at
    // once, which is the shape that turns an instrument into a load spike.
    const h = harness();
    for (const cpId of ["cp-1", "cp-2", "cp-3"]) {
      h.override.noteBootAccepted(cpId);
      h.override.noteBootAccepted(cpId);
    }
    expect(h.armed()).toBe(true);
    h.flush();
    expect(h.armed()).toBe(false);
    expect(h.calls).toEqual(["cp-1", "cp-2", "cp-3"]);
    expect(h.override.bootsObserved()).toBe(6);
    expect(h.override.rpcsIssued()).toBe(3);
  });

  it("issues a fresh RPC for a boot seen while one is already in flight", async () => {
    // The collapse must not swallow the case the dirty flag exists for. A boot
    // observed *after* an RPC was issued cannot be answered by that RPC: the
    // daemon may run its handler before the later boot's frame, and the later
    // boot then reinstalls the CSMS interval permanently. Only boots inside
    // one window collapse; a boot in a later window does not.
    const h = harness();
    h.override.noteBootAccepted("cp-1");
    h.flush();
    expect(h.calls).toEqual(["cp-1"]);

    // A second boot, a window later, while the first RPC is still travelling.
    h.override.noteBootAccepted("cp-1");
    h.flush();
    // Owed, not merged and not issued concurrently.
    expect(h.calls).toEqual(["cp-1"]);

    h.settle(0);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.calls).toEqual(["cp-1", "cp-1"]);

    h.settle(1);
    await h.override.idle();
    expect(h.override.reapplied()).toBe(2);
    expect(h.override.inFlightCount()).toBe(0);
  });

  it("ignores a charge point this run did not create", () => {
    // `--allow-existing` puts strangers' charge points on the same daemon, and
    // they emit `boot_notification` too. Rewriting their heartbeat interval would
    // make the benchmark a side effect on someone else's fleet.
    const h = harness((cpId) => cpId === "mine");
    h.override.noteBootAccepted("theirs");
    h.override.noteBootAccepted("mine");
    h.flush();
    expect(h.calls).toEqual(["mine"]);
    // And a stranger's boot is not even counted as observed traffic.
    expect(h.override.bootsObserved()).toBe(1);
  });

  it("counts a failed reapplication rather than swallowing it", async () => {
    // A failure means that charge point may be heartbeating at the CSMS's
    // interval for the rest of the run — a load the table's rows do not
    // describe — so the run has to be able to say so.
    const h = harness();
    h.override.noteBootAccepted("cp-1");
    h.flush();
    h.fail(0);
    await h.override.idle();
    expect(h.override.failures()).toBe(1);
    expect(h.override.reapplied()).toBe(0);
  });

  it("issues nothing once closed, including an owed reapplication", async () => {
    // Teardown deletes these charge points next; an RPC issued now races the
    // delete for a charge point whose load has already ended.
    const h = harness();
    h.override.noteBootAccepted("cp-1");
    h.flush();
    h.override.noteBootAccepted("cp-1");
    h.flush();
    h.override.close();
    h.settle(0);
    await h.override.idle();
    expect(h.calls).toEqual(["cp-1"]);
    h.override.noteBootAccepted("cp-1");
    h.flush();
    expect(h.calls).toEqual(["cp-1"]);
  });

  it("cancels an armed window on close, so no timer outlives the run", () => {
    // "The process never exits" is the defect class this tool's smoke test
    // exists for, and an armed `setTimeout` is one of its forms. An armed
    // window must also not fire an RPC at a charge point teardown is deleting.
    const h = harness();
    h.override.noteBootAccepted("cp-1");
    expect(h.armed()).toBe(true);
    h.override.close();
    expect(h.armed()).toBe(false);
    h.flush();
    expect(h.calls).toEqual([]);
  });

  it("keeps two charge points' reapplications independent", async () => {
    const h = harness();
    h.override.noteBootAccepted("cp-1");
    h.override.noteBootAccepted("cp-2");
    h.flush();
    expect(h.calls).toEqual(["cp-1", "cp-2"]);
    h.settle(0);
    h.settle(1);
    await h.override.idle();
    expect(h.override.reapplied()).toBe(2);
  });

  it("uses a window far below the fastest possible reconnect", () => {
    // The window is only safe because it cannot span two genuine boots.
    // `OCPPWebSocket`'s first reconnect backoff is 1s, before the connect and
    // the BootNotification round trip on top.
    expect(BOOT_COALESCE_MS).toBeLessThan(1000);
    expect(BOOT_COALESCE_MS).toBeGreaterThan(0);
  });
});
