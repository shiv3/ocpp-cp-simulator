import { describe, expect, it } from "vitest";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../../domain/types/OcppTypes";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "../../v201/inboundRegistryV201";
import { buildV21InboundRegistry } from "../inboundRegistryV21";

/** OCPP 2.1 K01: the profile options 2.1 adds and the station does not support. */

function station() {
  const chargePoint = createChargePoint(
    "CP-SET-PROFILE-21",
    DefaultBootNotification,
    1,
    "ws://stub",
    null,
    null,
    null,
    {},
    [],
    "OCPP-2.1",
    {},
  );
  const ctx = {
    chargePoint,
    logger: chargePoint.logger,
    sendCall: () => undefined,
  } as V201InboundContext;
  const entry = buildV21InboundRegistry().get("SetChargingProfile")!;
  const set = (
    profile: Record<string, unknown> = {},
    schedule: Record<string, unknown> = {},
    period: Record<string, unknown> = {},
  ) => {
    const payload = {
      evseId: 0,
      chargingProfile: {
        id: 5,
        stackLevel: 1,
        chargingProfilePurpose: "ChargingStationMaxProfile",
        chargingProfileKind: "Absolute",
        chargingSchedule: [
          {
            id: 1,
            chargingRateUnit: "W",
            chargingSchedulePeriod: [
              { startPeriod: 0, limit: 11000, ...period },
            ],
            ...schedule,
          },
        ],
        ...profile,
      },
    };
    // The request is schema-valid 2.1: the checks run on what the CSMS may send.
    expect(entry.validate(payload)).toBe(true);
    return (entry.handle(payload, ctx) as V201HandlerResult).response;
  };
  return { chargePoint, set };
}

const rejected = (reasonCode: string) => ({
  status: "Rejected",
  statusInfo: { reasonCode },
});

describe("OCPP 2.1 SetChargingProfile options the station does not support", () => {
  it("accepts a plain profile, as on 2.0.1", () => {
    expect(station().set()).toEqual({ status: "Accepted" });
  });

  it("accepts operationMode ChargingOnly, the default (K01.FR.110, K01.FR.111)", () => {
    const { chargePoint, set } = station();
    expect(set({}, {}, { operationMode: "ChargingOnly" })).toEqual({
      status: "Accepted",
    });
    expect(chargePoint.stationProfiles.all()).toHaveLength(1);
  });

  it.each([
    "Idle",
    "CentralSetpoint",
    "ExternalSetpoint",
    "ExternalLimits",
    "CentralFrequency",
    "LocalFrequency",
    "LocalLoadBalancing",
  ])(
    "rejects operationMode %s with InvalidOperationMode (K01.FR.115)",
    (operationMode) => {
      expect(station().set({}, {}, { operationMode })).toEqual(
        rejected("InvalidOperationMode"),
      );
    },
  );

  it.each(["PriorityCharging", "LocalGeneration"])(
    "rejects purpose %s with UnsupportedPurpose (K01.FR.120)",
    (chargingProfilePurpose) => {
      expect(station().set({ chargingProfilePurpose })).toEqual(
        rejected("UnsupportedPurpose"),
      );
    },
  );

  it("rejects dynUpdateInterval on a profile that is not Dynamic (K01.FR.122)", () => {
    expect(station().set({ dynUpdateInterval: 60 })).toEqual(
      rejected("InvalidProfile"),
    );
    expect(station().set({ dynUpdateTime: new Date().toISOString() })).toEqual(
      rejected("InvalidProfile"),
    );
  });

  it("rejects useLocalTime = true (K01.FR.123) and keeps useLocalTime = false", () => {
    expect(station().set({}, { useLocalTime: true })).toEqual(
      rejected("InvalidSchedule"),
    );
    expect(station().set({}, { useLocalTime: false })).toEqual({
      status: "Accepted",
    });
  });

  it("rejects randomizedDelay > 0 (K01.FR.124) and keeps randomizedDelay = 0", () => {
    expect(station().set({}, { randomizedDelay: 30 })).toEqual(
      rejected("InvalidSchedule"),
    );
    expect(station().set({}, { randomizedDelay: 0 })).toEqual({
      status: "Accepted",
    });
  });

  it("rejects limitAtSoC (K01.FR.125)", () => {
    expect(station().set({}, { limitAtSoC: { soc: 80, limit: 3000 } })).toEqual(
      rejected("InvalidSchedule"),
    );
  });

  it("rejects evseSleep = true outside operationMode Idle (K01.FR.126)", () => {
    expect(station().set({}, {}, { evseSleep: true })).toEqual(
      rejected("InvalidSchedule"),
    );
  });

  it("installs nothing when it rejects", () => {
    const { chargePoint, set } = station();
    set({}, { useLocalTime: true });
    expect(chargePoint.stationProfiles.all()).toEqual([]);
  });
});
