import { describe, expect, it } from "vitest";
import { emptyStationDocument, withSlice } from "../stationDocument";
import { setDeadline, initialTimers } from "../timers";

describe("station document", () => {
  it("starts with no slice at all", () => {
    expect(emptyStationDocument()).toEqual({ schema: 1 });
  });

  it("sets and drops a slice without touching the document it was given", () => {
    const empty = emptyStationDocument();
    const timers = setDeadline(initialTimers(), "a", 1);
    const withTimers = withSlice(empty, "timers", timers);
    expect(empty).toEqual({ schema: 1 });
    expect(withTimers).toEqual({ schema: 1, timers });
    expect(Object.keys(withSlice(withTimers, "timers", undefined))).toEqual([
      "schema",
    ]);
    expect(JSON.parse(JSON.stringify(withTimers))).toEqual(withTimers);
  });
});
