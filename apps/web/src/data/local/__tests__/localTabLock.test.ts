import { describe, expect, it } from "vitest";

import {
  claimLocalModeLock,
  LOCAL_MODE_LOCK_NAME,
  type LocalModeLockManager,
} from "../localTabLock";

/** In-memory stand-in with the Web Locks `ifAvailable` semantics. */
function fakeLocks(): LocalModeLockManager & { holders: Map<string, number> } {
  const holders = new Map<string, number>();
  return {
    holders,
    request(name, options, callback) {
      if (options.ifAvailable && (holders.get(name) ?? 0) > 0) {
        return callback(null);
      }
      holders.set(name, (holders.get(name) ?? 0) + 1);
      return callback({ name }).finally(() => {
        holders.set(name, (holders.get(name) ?? 1) - 1);
      });
    },
  };
}

describe("claimLocalModeLock (ARCH-15)", () => {
  it("gives the first tab the lock and the second tab none", async () => {
    const locks = fakeLocks();
    const first = await claimLocalModeLock(locks);
    const second = await claimLocalModeLock(locks);

    expect(first).toMatchObject({ held: true, supported: true });
    expect(second).toMatchObject({ held: false, supported: true });
    expect(locks.holders.get(LOCAL_MODE_LOCK_NAME)).toBe(1);
  });

  it("lets another tab claim it after release, and release is idempotent", async () => {
    const locks = fakeLocks();
    const first = await claimLocalModeLock(locks);
    first.release();
    first.release();
    await Promise.resolve();
    await Promise.resolve();

    expect(locks.holders.get(LOCAL_MODE_LOCK_NAME)).toBe(0);
    expect(await claimLocalModeLock(locks)).toMatchObject({ held: true });
  });

  it("keeps today's behaviour where the Web Locks API is missing", async () => {
    expect(await claimLocalModeLock(null)).toMatchObject({
      held: true,
      supported: false,
    });
  });

  it("rejects when the lock request itself fails", async () => {
    const failing: LocalModeLockManager = {
      request: () => Promise.reject(new Error("SecurityError")),
    };
    await expect(claimLocalModeLock(failing)).rejects.toThrow("SecurityError");
  });
});
