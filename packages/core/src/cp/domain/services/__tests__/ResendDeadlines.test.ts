import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../../shared/clock";
import { ResendDeadlines } from "../ResendDeadlines";
import { StationTimers } from "../StationTimers";

describe("ResendDeadlines", () => {
  it("holds the waiting entry, shows the deadline as station timer state, and hands the entry over when it falls due", async () => {
    const clock = new VirtualClock({ start: 0 });
    const timers = new StationTimers(clock);
    const due: string[] = [];
    const resends = new ResendDeadlines<string>(timers, "resend", (entry) =>
      due.push(`${entry}@${clock.now()}`),
    );
    const first = resends.arm("a", 300);
    resends.arm("b", 100);
    expect(timers.snapshot().deadlines[`resend:${first}`]?.dueAt).toBe(300);
    expect(resends.values()).toEqual(["a", "b"]);
    await clock.advanceBy(1000);
    expect(due).toEqual(["b@100", "a@300"]);
    expect(resends.size).toBe(0);
    expect(timers.armed()).toEqual([]);
  });

  it("cancels one entry or all of them without running them", async () => {
    const clock = new VirtualClock({ start: 0 });
    const timers = new StationTimers(clock);
    const due: string[] = [];
    const resends = new ResendDeadlines<string>(timers, "resend", (entry) =>
      due.push(entry),
    );
    const a = resends.arm("a", 100);
    resends.arm("b", 200);
    resends.arm("c", 300);
    resends.cancel(a);
    expect(resends.entries().map(([, entry]) => entry)).toEqual(["b", "c"]);
    resends.clear();
    await clock.advanceBy(1000);
    expect(due).toEqual([]);
    expect(timers.armed()).toEqual([]);
  });
});
