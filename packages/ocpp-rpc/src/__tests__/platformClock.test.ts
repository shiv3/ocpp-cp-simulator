import { afterEach, describe, expect, it, vi } from "vitest";
import { platformClock } from "../platformClock";

describe("platformClock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the callback after the delay", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    platformClock.setTimeout(fn, 100);
    vi.advanceTimersByTime(99);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("clearTimeout cancels it", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const handle = platformClock.setTimeout(fn, 100);
    platformClock.clearTimeout(handle);
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
  });

  it("looks the platform timer up at call time, so fake timers installed later are used", () => {
    const fn = vi.fn();
    vi.useFakeTimers();
    platformClock.setTimeout(fn, 5);
    vi.advanceTimersByTime(5);
    expect(fn).toHaveBeenCalled();
  });
});
