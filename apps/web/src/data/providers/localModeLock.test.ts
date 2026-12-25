import { describe, expect, it } from "vitest";
import { acquireLocalModeOwnership } from "./localModeLock";

import { fakeLocks } from "./fakeLocks.testHelper";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("acquireLocalModeOwnership", () => {
  it("a lock freed within the wait ends as owner", async () => {
    const { locks } = fakeLocks();
    const first = await acquireLocalModeOwnership({ locks, waitMs: 500 });
    if (first.status !== "owner") throw new Error("expected owner");
    setTimeout(() => first.release(), 300);
    const second = await acquireLocalModeOwnership({ locks, waitMs: 1000 });
    expect(second.status).toBe("owner");
  });

  it("a lock still held when the wait runs out is another tab", async () => {
    const { locks, queued } = fakeLocks();
    const first = await acquireLocalModeOwnership({ locks, waitMs: 500 });
    expect(first.status).toBe("owner");
    const second = await acquireLocalModeOwnership({ locks, waitMs: 100 });
    expect(second.status).toBe("other-tab");
    expect(queued()).toBe(0);
  });

  it("mount, unmount, mount ends as owner (StrictMode)", async () => {
    const { locks, queued } = fakeLocks();
    const abort1 = new AbortController();
    const first = acquireLocalModeOwnership({
      locks,
      waitMs: 1000,
      signal: abort1.signal,
    });
    const owner1 = await first;
    // the first mount's cleanup: releases what it got
    if (owner1.status === "owner") owner1.release();
    abort1.abort();
    const second = await acquireLocalModeOwnership({ locks, waitMs: 1000 });
    expect(second.status).toBe("owner");
    expect(queued()).toBe(0);
  });

  it("an abort withdraws the waiting request", async () => {
    const { locks, queued } = fakeLocks();
    const holder = await acquireLocalModeOwnership({ locks, waitMs: 500 });
    expect(holder.status).toBe("owner");
    const abort = new AbortController();
    const waiting = acquireLocalModeOwnership({
      locks,
      waitMs: 5000,
      signal: abort.signal,
    });
    await sleep(10);
    expect(queued()).toBe(1);
    abort.abort();
    expect((await waiting).status).toBe("cancelled");
    expect(queued()).toBe(0);
    // and the holder letting go grants it to nobody
    if (holder.status === "owner") holder.release();
    await sleep(10);
    expect(queued()).toBe(0);
  });

  it("keeps today's behaviour without Web Locks, or when the request fails for another reason", async () => {
    expect(
      (await acquireLocalModeOwnership({ locks: undefined, waitMs: 10 }))
        .status,
    ).toBe(
      typeof navigator !== "undefined" && navigator.locks
        ? "owner"
        : "unsupported",
    );
    const broken = {
      request: () => Promise.reject(new Error("SecurityError")),
    } as unknown as Pick<LockManager, "request">;
    expect(
      (await acquireLocalModeOwnership({ locks: broken, waitMs: 10 })).status,
    ).toBe("unsupported");
  });
});
