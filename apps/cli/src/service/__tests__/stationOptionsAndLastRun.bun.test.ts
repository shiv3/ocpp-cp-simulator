import { describe, expect, test } from "bun:test";
import { LastRunStatuses } from "../lastRunStatuses";
import { stationOptionsOf } from "../stationOptions";

const status = (state: string) => ({ state }) as never;

describe("stationOptionsOf", () => {
  test("everything off gives an empty object", () => {
    expect(stationOptionsOf({})).toEqual({});
    expect(
      stationOptionsOf({
        reservationAuthorizeIdTag: false,
        emptyMeterValues: false,
      }),
    ).toEqual({});
  });

  test("each option is present only when on", () => {
    expect(stationOptionsOf({ reservationAuthorizeIdTag: true })).toEqual({
      reservationAuthorizeIdTag: true,
    });
    expect(stationOptionsOf({ emptyMeterValues: true })).toEqual({
      emptyMeterValues: true,
    });
    expect(stationOptionsOf({ meterValueDecimalSeparator: "," })).toEqual({
      meterValueDecimalSeparator: ",",
    });
  });

  test("all together", () => {
    expect(
      stationOptionsOf({
        reservationAuthorizeIdTag: true,
        emptyMeterValues: true,
        meterValueDecimalSeparator: ",",
      }),
    ).toEqual({
      reservationAuthorizeIdTag: true,
      emptyMeterValues: true,
      meterValueDecimalSeparator: ",",
    });
  });

  test("does not copy unrelated keys", () => {
    const out = stationOptionsOf({
      emptyMeterValues: true,
      extra: 1,
    } as never);
    expect(Object.keys(out)).toEqual(["emptyMeterValues"]);
  });
});

describe("LastRunStatuses", () => {
  test("is empty with no last finished scenario", () => {
    const m = new LastRunStatuses();
    expect(m.size).toBe(0);
    expect(m.lastFinishedScenarioId).toBeNull();
  });

  test("set records the scenario whose run finished last", () => {
    const m = new LastRunStatuses();
    m.set("a", status("completed"));
    m.set("b", status("error"));
    expect(m.lastFinishedScenarioId).toBe("b");
    expect(m.get("a")).toEqual({ state: "completed" });
  });

  test("a later run of an earlier scenario moves the marker back", () => {
    const m = new LastRunStatuses();
    m.set("a", status("completed"));
    m.set("b", status("completed"));
    m.set("a", status("error"));
    expect(m.lastFinishedScenarioId).toBe("a");
    expect(m.get("a")).toEqual({ state: "error" });
    expect(m.size).toBe(2);
  });

  test("deleting the last entry keeps the marker, but no status is found", () => {
    const m = new LastRunStatuses();
    m.set("a", status("completed"));
    m.delete("a");
    expect(m.lastFinishedScenarioId).toBe("a");
    expect(m.get("a")).toBeUndefined();
  });

  test("set returns the map so calls chain", () => {
    const m = new LastRunStatuses();
    expect(m.set("a", status("x"))).toBe(m);
  });
});
