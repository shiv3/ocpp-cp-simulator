import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import { makeChargePoint } from "./chargePointFixtures";
import type { ActiveChargingProfile } from "../../connector/Connector";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
} from "../../types/OcppTypes";

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

function profile(
  over: Partial<ActiveChargingProfile> = {},
): ActiveChargingProfile {
  return {
    chargingProfileId: 1,
    connectorId: 0,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
    chargingProfileKind: ChargingProfileKindType.Absolute,
    chargingRateUnit: ChargingRateUnitType.W,
    chargingSchedulePeriods: [{ startPeriod: 0, limit: 5000 }],
    ...over,
  };
}

describe("the charging profiles of a station", () => {
  it("are the chargingProfiles slice of its document, for the station and for each connector", () => {
    const cp = makeChargePoint({ connectorCount: 2 });
    stations.push(cp);
    expect(cp.stationDocument.chargingProfiles).toBeUndefined();
    cp.applyChargingProfile(
      profile({ chargingProfileId: 1 }),
      "SetChargingProfile",
    );
    cp.applyChargingProfile(
      profile({
        chargingProfileId: 2,
        connectorId: 2,
        chargingProfilePurpose: ChargingProfilePurposeType.TxDefaultProfile,
      }),
      "SetChargingProfile",
    );
    const slice = cp.stationDocument.chargingProfiles;
    expect(slice?.station?.map((p) => p.chargingProfileId)).toEqual([1]);
    expect(slice?.connectors?.["2"]?.map((p) => p.chargingProfileId)).toEqual([
      2,
    ]);
    expect(cp.getConnector(2)?.chargingProfiles).toHaveLength(1);
    expect(cp.getConnector(1)?.chargingProfiles).toEqual([]);
    expect(JSON.parse(JSON.stringify(cp.stationDocument))).toEqual(
      cp.stationDocument,
    );
  });

  it("leave the document when they are cleared, and when their connector is removed", () => {
    const cp = makeChargePoint({ connectorCount: 2 });
    stations.push(cp);
    cp.applyChargingProfile(
      profile({ chargingProfileId: 1 }),
      "SetChargingProfile",
    );
    cp.applyChargingProfile(
      profile({ chargingProfileId: 2, connectorId: 2 }),
      "SetChargingProfile",
    );
    expect(cp.removeConnector(2)).toBe(true);
    expect(cp.stationDocument.chargingProfiles?.connectors).toBeUndefined();
    cp.clearChargingProfiles(undefined, {}, "ClearChargingProfile");
    expect(cp.stationDocument.chargingProfiles).toBeUndefined();
  });

  it("are not kept by a new station of the same id, as before", () => {
    const first = makeChargePoint({ id: "cp-restart" });
    stations.push(first);
    first.applyChargingProfile(profile(), "SetChargingProfile");
    const second = makeChargePoint({ id: "cp-restart" });
    stations.push(second);
    expect(second.stationDocument.chargingProfiles).toBeUndefined();
  });
});
