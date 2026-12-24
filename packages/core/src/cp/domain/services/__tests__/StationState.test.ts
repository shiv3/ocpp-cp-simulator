import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../../shared/clock";
import { StationState } from "../StationState";
import { StationTimers } from "../StationTimers";

describe("StationState", () => {
  it("starts as a document with no slice and applies a change to one slice", () => {
    const state = new StationState();
    expect(state.document()).toEqual({ schema: 1 });
    const before = state.document();
    const result = state.apply("localAuthList", (current) => ({
      next: { version: (current?.version ?? 0) + 1, entries: {} },
      result: "bumped",
    }));
    expect(result).toBe("bumped");
    expect(state.get("localAuthList")).toEqual({ version: 1, entries: {} });
    expect(state.document()).toEqual({
      schema: 1,
      localAuthList: { version: 1, entries: {} },
    });
    // The value a caller read is not changed under it.
    expect(before).toEqual({ schema: 1 });
  });

  it("drops a slice that is set to nothing, and keeps the document when nothing changed", () => {
    const state = new StationState();
    state.put("localAuthList", { version: 2, entries: {} });
    state.put("localAuthList", undefined);
    expect(Object.keys(state.document())).toEqual(["schema"]);
    const same = state.document();
    state.put("localAuthList", undefined);
    expect(state.document()).toBe(same);
  });

  it("is plain JSON", () => {
    const state = new StationState();
    state.put("localAuthList", {
      version: 3,
      entries: { a: { status: "Accepted" } },
    });
    expect(JSON.parse(JSON.stringify(state.document()))).toEqual(
      state.document(),
    );
  });

  it("holds the timers of the station beside the other slices, and no timers slice before one is armed", () => {
    const clock = new VirtualClock({ start: 1000 });
    const state = new StationState();
    const timers = new StationTimers(clock, state);
    expect(state.get("timers")).toBeUndefined();
    timers.register("beat", () => undefined);
    timers.arm("beat", 500);
    expect(state.get("timers")?.deadlines.beat?.dueAt).toBe(1500);
    expect(timers.snapshot()).toBe(state.get("timers"));
    timers.dispose();
    expect(state.get("timers")).toBeUndefined();
  });
});
