import { describe, expect, it } from "vitest";

import { chargerCapabilitiesProblem } from "../ChargerCapabilities";
import { profileRefusal, smartChargingProblem } from "../smartChargingPolicy";
import { chargerCapabilitiesSchema } from "@ocpp-cp-simulator/contracts/chargerCapabilities";

describe("chargerCapabilities.smartCharging: what is refused when the station is made", () => {
  it("accepts a well-formed block", () => {
    expect(
      smartChargingProblem({
        acceptStackLevels: { min: 0, max: 3 },
        acceptPurposes: ["TxProfile", "TxDefaultProfile"],
        acceptKinds: ["Absolute", "Relative"],
        acceptRateUnits: ["A"],
        applyLimit: "acceptedNotApplied",
        profilesLostOn: ["boot", "transactionEnd:all"],
      }),
    ).toBeNull();
    expect(smartChargingProblem({})).toBeNull();
  });

  it.each([
    [[], /must be an object/],
    [{ nope: 1 }, /nope is not a field/],
    [{ acceptStackLevels: { min: 4, max: 2 } }, /min is above max/],
    [{ acceptStackLevels: { min: -1 } }, /min must be an integer/],
    [{ acceptStackLevels: { low: 1 } }, /low is not a field/],
    [{ acceptPurposes: ["Bogus"] }, /"Bogus" is not one of/],
    [{ acceptPurposes: [] }, /non-empty list/],
    [{ acceptKinds: ["Absolute", "Absolute"] }, /twice/],
    [{ acceptRateUnits: ["kW"] }, /acceptRateUnits/],
    [{ applyLimit: "never" }, /applyLimit must be/],
    [{ profilesLostOn: ["reboot"] }, /profilesLostOn/],
  ])("refuses %j", (block, message) => {
    expect(smartChargingProblem(block)).toMatch(message);
  });

  it("is reported with the path of the capabilities block, and the schema agrees", () => {
    expect(
      chargerCapabilitiesProblem({
        connectors: [],
        smartCharging: { applyLimit: "x" },
      }),
    ).toMatch(/^chargerCapabilities smartCharging\.applyLimit/);
    expect(
      chargerCapabilitiesSchema.safeParse({
        connectors: [],
        smartCharging: { acceptKinds: ["Relative"], nope: 1 },
      }).success,
    ).toBe(false);
    expect(
      chargerCapabilitiesSchema.safeParse({
        connectors: [],
        smartCharging: { acceptKinds: ["Relative"] },
      }).success,
    ).toBe(true);
  });
});

describe("profileRefusal", () => {
  const profile = {
    stackLevel: 1,
    chargingProfilePurpose: "ChargePointMaxProfile",
    chargingProfileKind: "Absolute",
    chargingRateUnit: "A",
  };
  it("takes the 2.x name of the station max purpose", () => {
    expect(
      profileRefusal(
        { acceptPurposes: ["ChargingStationMaxProfile"] },
        profile,
      ),
    ).toBeNull();
  });
  it("names the first rule broken", () => {
    expect(
      profileRefusal(
        { acceptStackLevels: { max: 0 }, acceptKinds: ["Relative"] },
        profile,
      )?.code,
    ).toBe("InvalidStackLevel");
    expect(profileRefusal(undefined, profile)).toBeNull();
  });
});
