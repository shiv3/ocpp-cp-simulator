import { describe, expect, it } from "vitest";
import {
  changeAvailability,
  effectiveAvailability,
  type AvailabilityChange,
  type AvailabilityState,
} from "../availability";

const after = (...changes: AvailabilityChange[]) =>
  changes.reduce<AvailabilityState | undefined>(changeAvailability, undefined);

const station = (to: "Operative" | "Inoperative") =>
  ({ level: "station", to }) as const;
const evse = (evseId: number, to: "Operative" | "Inoperative") =>
  ({ level: "evse", evseId, to }) as const;
const connector = (connectorId: number, to: "Operative" | "Inoperative") =>
  ({ level: "connector", connectorId, to }) as const;

/** Connectors 1 and 2 are EVSE 1, connector 3 is EVSE 2. */
const each = (
  state: AvailabilityState | undefined,
  latestRequestWins = false,
) =>
  [1, 2, 3].map(
    (connectorId) =>
      effectiveAvailability(
        state,
        { connectorId, evseId: connectorId < 3 ? 1 : 2 },
        latestRequestWins,
      ) === "Operative",
  );

describe("availability on three levels", () => {
  it("is on offer when station, EVSE and connector are Operative", () => {
    expect(each(undefined)).toEqual([true, true, true]);
    expect(each(after(connector(1, "Inoperative")))).toEqual([
      false,
      true,
      true,
    ]);
    expect(each(after(evse(1, "Inoperative")))).toEqual([false, false, true]);
    expect(each(after(station("Inoperative")))).toEqual([false, false, false]);
  });

  it("keeps what a lower level was set to (2.0.1 G04 Note 1)", () => {
    const set = [connector(1, "Inoperative"), evse(1, "Inoperative")] as const;
    expect(each(after(...set, evse(1, "Operative")))).toEqual([
      false,
      true,
      true,
    ]);
    expect(
      each(after(...set, station("Inoperative"), station("Operative"))),
    ).toEqual([false, false, true]);
  });

  it("takes a change of a lower level that is hidden, and shows it later", () => {
    const hidden = [
      evse(1, "Inoperative"),
      station("Inoperative"),
      evse(1, "Operative"),
      connector(3, "Inoperative"),
    ] as const;
    expect(each(after(...hidden))).toEqual([false, false, false]);
    expect(each(after(...hidden, station("Operative")))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("holds nothing when everything is Operative again", () => {
    expect(
      after(
        connector(1, "Inoperative"),
        evse(1, "Inoperative"),
        station("Inoperative"),
        connector(1, "Operative"),
        evse(1, "Operative"),
        station("Operative"),
      ),
    ).toBeUndefined();
    expect(
      after(
        { level: "all", connectorIds: [1, 2, 3], to: "Inoperative" },
        { level: "all", connectorIds: [1, 2, 3], to: "Operative" },
      ),
    ).toBeUndefined();
  });

  // Behaviour waiting for a decision: a station without a topology.
  it("lets the latest request win on a station without a topology", () => {
    const named = after(station("Inoperative"), connector(1, "Operative"));
    expect(each(named)).toEqual([false, false, false]);
    expect(each(named, true)).toEqual([true, false, false]);
    // The next change of the station counts for every connector again.
    expect(
      each(changeAvailability(named, station("Inoperative")), true),
    ).toEqual([false, false, false]);
  });
});
