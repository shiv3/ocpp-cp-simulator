import { describe, expect, it } from "vitest";
import {
  partitionProfiles,
  profilesOf,
  upsertProfile,
  withProfiles,
  type ChargingProfileValue,
  type ChargingProfilesState,
} from "../chargingProfiles";

function profile(
  over: Partial<ChargingProfileValue> = {},
): ChargingProfileValue {
  return {
    chargingProfileId: 1,
    connectorId: 0,
    stackLevel: 0,
    chargingProfilePurpose: "ChargePointMaxProfile",
    chargingProfileKind: "Absolute",
    chargingRateUnit: "W",
    chargingSchedulePeriods: [{ startPeriod: 0, limit: 5000 }],
    ...over,
  };
}

describe("charging profiles slice", () => {
  it("is absent while no layer holds a profile, and plain JSON otherwise", () => {
    expect(withProfiles(undefined, 0, [])).toBeUndefined();
    expect(withProfiles(undefined, 2, [])).toBeUndefined();
    let state = withProfiles(undefined, 0, [profile()]);
    state = withProfiles(state, 2, [
      profile({ chargingProfileId: 2, connectorId: 2, stackLevel: 3 }),
    ]);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    expect(Object.keys(state?.connectors ?? {})).toEqual(["2"]);
    expect(profilesOf(state, 0)).toHaveLength(1);
    expect(profilesOf(state, 2)[0]?.stackLevel).toBe(3);
    expect(profilesOf(state, 5)).toEqual([]);
    expect(profilesOf(undefined, 0)).toEqual([]);
  });

  it("drops a layer that is emptied, and the slice with the last layer", () => {
    const both = withProfiles(withProfiles(undefined, 0, [profile()]), 1, [
      profile({ connectorId: 1 }),
    ]) as ChargingProfilesState;
    const stationOnly = withProfiles(both, 1, []);
    expect(stationOnly).toEqual({ station: [profile()] });
    expect(withProfiles(stationOnly, 0, [])).toBeUndefined();
    const connectorOnly = withProfiles(both, 0, []);
    expect(Object.keys(connectorOnly ?? {})).toEqual(["connectors"]);
  });

  it("replaces by id, and by slot when asked, without touching its input", () => {
    const a = profile({ chargingProfileId: 1, stackLevel: 1 });
    const b = profile({ chargingProfileId: 2, stackLevel: 2 });
    const list = [a, b];
    const same = upsertProfile(
      list,
      profile({ chargingProfileId: 1, stackLevel: 9 }),
    );
    expect(same.replaced).toBe(true);
    expect(same.profiles.map((p) => p.chargingProfileId)).toEqual([2, 1]);
    const slot = upsertProfile(
      list,
      profile({ chargingProfileId: 3, stackLevel: 2 }),
      { replaceSameSlot: true },
    );
    expect(slot.profiles.map((p) => p.chargingProfileId)).toEqual([1, 3]);
    expect(slot.replaced).toBe(true);
    expect(
      upsertProfile(list, profile({ chargingProfileId: 3, stackLevel: 2 }))
        .replaced,
    ).toBe(false);
    expect(list).toEqual([a, b]);
  });

  it("splits by every given criterion", () => {
    const list = [
      profile({ chargingProfileId: 1, stackLevel: 1 }),
      profile({
        chargingProfileId: 2,
        stackLevel: 1,
        chargingProfilePurpose: "TxDefaultProfile",
      }),
    ];
    expect(partitionProfiles(list, { stackLevel: 1 }).removed).toHaveLength(2);
    expect(
      partitionProfiles(list, {
        stackLevel: 1,
        purpose: "TxDefaultProfile",
      }).removed.map((p) => p.chargingProfileId),
    ).toEqual([2]);
    expect(partitionProfiles(list, {}).removed).toHaveLength(2);
    expect(partitionProfiles(list, { profileId: 9 }).kept).toHaveLength(2);
  });
});
