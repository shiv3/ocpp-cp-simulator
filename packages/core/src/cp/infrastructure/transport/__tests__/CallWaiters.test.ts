import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SimClock } from "../../../shared/clock";
import { CallWaiters } from "../CallWaiters";

describe("CallWaiters", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = () =>
    new CallWaiters<string>(100, (id) => new Error(`${id} timed out`));

  it("resolves the waiter registered under an id, once", async () => {
    const waiters = make();
    const answer = waiters.register("a");
    waiters.resolve("a", "ok");
    waiters.resolve("a", "again");
    await expect(answer).resolves.toBe("ok");
  });

  it("rejects on its timer and forgets the id", async () => {
    const waiters = make();
    const answer = waiters.register("a");
    vi.advanceTimersByTime(100);
    await expect(answer).rejects.toThrow("a timed out");
    // Settling a forgotten id is a no-op.
    waiters.reject("a", new Error("late"));
  });

  it("refuses a second waiter under an id in flight, and keeps the first one and its timer", async () => {
    const waiters = make();
    const first = waiters.register("a");
    vi.advanceTimersByTime(60);
    await expect(waiters.register("a")).rejects.toThrow(
      'a caller already waits for the answer to "a"',
    );
    expect(waiters.has("a")).toBe(true);
    // The first waiter's own timer still fires, at its own deadline.
    vi.advanceTimersByTime(39);
    expect(waiters.has("a")).toBe(true);
    vi.advanceTimersByTime(1);
    await expect(first).rejects.toThrow("a timed out");
    expect(waiters.has("a")).toBe(false);
    // The id is free again.
    const again = waiters.register("a");
    waiters.resolve("a", "ok");
    await expect(again).resolves.toBe("ok");
  });

  it("rejects every pending waiter", async () => {
    const waiters = make();
    const a = waiters.register("a");
    const b = waiters.register("b");
    waiters.rejectAll((id) => new Error(`${id} closed`));
    await expect(a).rejects.toThrow("a closed");
    await expect(b).rejects.toThrow("b closed");
    vi.advanceTimersByTime(100);
  });

  it("ignores an id nobody waits for", () => {
    expect(() => make().resolve("nobody", "x")).not.toThrow();
  });
});

// A clock with only the two timer calls the waiters use; the handles are
// opaque to them.
function timerClock(
  setTimeout: (fn: () => void, ms: number) => unknown,
  clearTimeout: (handle: unknown) => void,
): SimClock {
  return { setTimeout, clearTimeout } as unknown as SimClock;
}

describe("CallWaiters on an injected clock", () => {
  it("reads the clock when a waiter is registered", async () => {
    const armed: number[] = [];
    const cleared: unknown[] = [];
    let current = timerClock(
      (_fn, ms) => {
        armed.push(ms);
        return `t${armed.length}`;
      },
      (handle) => cleared.push(handle),
    );
    const waiters = new CallWaiters<string>(
      250,
      (id) => new Error(id),
      () => current,
    );
    const answer = waiters.register("a");
    waiters.resolve("a", "ok");
    await expect(answer).resolves.toBe("ok");
    expect(armed).toEqual([250]);
    expect(cleared).toEqual(["t1"]);

    // A clock swapped in later is the one the next waiter uses.
    const later: unknown[] = [];
    current = timerClock(
      () => "late",
      (handle) => later.push(handle),
    );
    const second = waiters.register("b");
    waiters.reject("b", new Error("no"));
    await expect(second).rejects.toThrow("no");
    expect(later).toEqual(["late"]);
  });

  it("clears a waiter's timer on the clock that armed it, even after a swap", async () => {
    // Two independent clocks that both hand out handle 1.
    const makeClock = () => {
      const timers = new Map<number, () => void>();
      const clock = timerClock(
        (fn) => {
          timers.set(1, fn);
          return 1;
        },
        (handle) => timers.delete(handle as number),
      );
      return { clock, fire: () => [...timers.values()].forEach((fn) => fn()) };
    };
    const first = makeClock();
    const second = makeClock();
    let current = first.clock;
    const waiters = new CallWaiters<string>(
      100,
      (id) => new Error(`${id} timed out`),
      () => current,
    );
    const a = waiters.register("a");
    current = second.clock;
    const b = waiters.register("b");

    waiters.resolve("a", "ok");
    await expect(a).resolves.toBe("ok");
    second.fire();
    await expect(b).rejects.toThrow("b timed out");
  });
});
