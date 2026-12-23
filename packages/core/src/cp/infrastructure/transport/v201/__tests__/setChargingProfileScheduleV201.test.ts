import { describe, expect, it } from "vitest";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../../domain/types/OcppTypes";
import type { V201InboundContext } from "../inboundRegistryV201";
import { handleSetChargingProfileV201 } from "../smartChargingV201";

const START = "2026-11-09T00:00:00Z";

type Profile = Record<string, unknown> & {
  chargingSchedule?: Record<string, unknown>[];
};

function station(version: "OCPP-2.0.1" | "OCPP-2.1") {
  const chargePoint = createChargePoint(
    "CP-SET-PROFILE-SCHEDULE",
    DefaultBootNotification,
    2,
    "ws://stub",
    null,
    null,
    null,
    {},
    [],
    version,
    {},
  );
  const ctx = {
    chargePoint,
    logger: chargePoint.logger,
    sendCall: () => undefined,
  } as V201InboundContext;
  const schedule = (periods: Record<string, unknown>[], id = 1) => ({
    id,
    startSchedule: START,
    chargingRateUnit: "W",
    chargingSchedulePeriod: periods,
  });
  const set = (evseId: number, over: Profile = {}) =>
    handleSetChargingProfileV201(
      {
        evseId,
        chargingProfile: {
          id: 1,
          stackLevel: 0,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Absolute",
          chargingSchedule: [schedule([{ startPeriod: 0, limit: 7000 }])],
          ...over,
        },
      },
      ctx,
    ).response;
  const installed = () => [
    ...chargePoint.stationProfiles.all(),
    ...[...chargePoint.connectors.values()].flatMap((c) => c.chargingProfiles),
  ];
  return { set, schedule, installed };
}

const invalidSchedule = {
  status: "Rejected",
  statusInfo: { reasonCode: "InvalidSchedule" },
};

describe.each(["OCPP-2.0.1", "OCPP-2.1"] as const)(
  "%s SetChargingProfile schedule checks (K01)",
  (version) => {
    it("rejects a schedule whose first period does not start at 0 (K01.FR.31)", () => {
      const { set, schedule, installed } = station(version);
      expect(
        set(1, {
          chargingSchedule: [schedule([{ startPeriod: 60, limit: 7000 }])],
        }),
      ).toEqual(invalidSchedule);
      expect(installed()).toEqual([]);
    });

    it("rejects periods that are not in increasing startPeriod order (K01.FR.35)", () => {
      const { set, schedule, installed } = station(version);
      for (const periods of [
        [
          { startPeriod: 0, limit: 7000 },
          { startPeriod: 600, limit: 5000 },
          { startPeriod: 300, limit: 3000 },
        ],
        [
          { startPeriod: 0, limit: 7000 },
          { startPeriod: 0, limit: 5000 },
        ],
      ]) {
        expect(set(1, { chargingSchedule: [schedule(periods)] })).toEqual(
          invalidSchedule,
        );
      }
      expect(installed()).toEqual([]);
    });

    it("rejects a Relative ChargingStationMaxProfile (K01.FR.38)", () => {
      const { set, installed } = station(version);
      expect(
        set(0, {
          chargingProfilePurpose: "ChargingStationMaxProfile",
          chargingProfileKind: "Relative",
          chargingSchedule: [
            {
              id: 1,
              chargingRateUnit: "W",
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
            },
          ],
        }),
      ).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "InvalidProfile" },
      });
      expect(installed()).toEqual([]);
    });

    it("rejects more than one chargingSchedule outside ISO 15118 (K01.FR.34)", () => {
      const { set, schedule, installed } = station(version);
      expect(
        set(1, {
          chargingSchedule: [
            schedule([{ startPeriod: 0, limit: 7000 }], 1),
            schedule([{ startPeriod: 0, limit: 3000 }], 2),
          ],
        }),
      ).toEqual(invalidSchedule);
      expect(installed()).toEqual([]);
    });

    it("rejects phaseToUse: the station cannot switch phases (K01.FR.48)", () => {
      const { set, schedule, installed } = station(version);
      expect(
        set(1, {
          chargingSchedule: [
            schedule([
              { startPeriod: 0, limit: 7000, numberPhases: 1, phaseToUse: 2 },
            ]),
          ],
        }),
      ).toEqual(invalidSchedule);
      expect(installed()).toEqual([]);
    });

    it("answers UnknownEVSE for an EVSE the station does not have (K01.FR.28)", () => {
      const { set, installed } = station(version);
      expect(set(9)).toEqual({
        status: "Rejected",
        statusInfo: { reasonCode: "UnknownEVSE" },
      });
      expect(installed()).toEqual([]);
    });

    it("still accepts a valid schedule", () => {
      const { set, schedule, installed } = station(version);
      expect(
        set(1, {
          chargingSchedule: [
            schedule([
              { startPeriod: 0, limit: 7000, numberPhases: 3 },
              { startPeriod: 300, limit: 5000 },
            ]),
          ],
        }),
      ).toEqual({ status: "Accepted" });
      expect(installed()).toHaveLength(1);
    });
  },
);
