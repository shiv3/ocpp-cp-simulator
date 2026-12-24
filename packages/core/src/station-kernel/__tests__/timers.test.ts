import { describe, expect, it } from "vitest";
import {
  clearDeadline,
  dueNames,
  initialTimers,
  nextPeriodicDue,
  setDeadline,
  timerNames,
} from "../timers";

describe("timers slice", () => {
  it("is plain JSON", () => {
    const s = setDeadline(setDeadline(initialTimers(), "a", 10), "b:1", 5);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it("orders by due time, then by the order the deadlines were set in", () => {
    let s = initialTimers();
    s = setDeadline(s, "late", 20);
    s = setDeadline(s, "x", 10);
    s = setDeadline(s, "y", 10);
    s = setDeadline(s, "early", 1);
    expect(timerNames(s)).toEqual(["early", "x", "y", "late"]);
    // Moving a deadline puts it behind the others already due then.
    s = setDeadline(s, "x", 10);
    expect(dueNames(s, 10)).toEqual(["early", "y", "x"]);
  });

  it("clears one name and leaves the state untouched for an unknown one", () => {
    const s = setDeadline(initialTimers(), "a", 1);
    expect(clearDeadline(s, "zzz")).toBe(s);
    expect(timerNames(clearDeadline(s, "a"))).toEqual([]);
    expect(s.deadlines.a).toBeDefined();
  });
});

describe("nextPeriodicDue", () => {
  it("is one period on, or the first grid point after now when whole periods were missed", () => {
    expect(nextPeriodicDue(1000, 1000, 1037)).toBe(2000);
    expect(nextPeriodicDue(1000, 1000, 2000)).toBe(3000);
    expect(nextPeriodicDue(1000, 1000, 4500)).toBe(5000);
    expect(nextPeriodicDue(1000, 1000, 900)).toBe(2000);
  });
});
