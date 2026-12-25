import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChargePoint } from "../../../../../domain/charge-point/__tests__/chargePointFixtures";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
} from "../../../../../domain/types/OcppTypes";
import { GetCompositeScheduleHandler } from "../SmartChargingHandlers";
import { handleGetCompositeScheduleV201 } from "../../../v201/smartChargingV201";

// GetCompositeSchedule while a transaction runs: the first period equals the
// limit in force (the enforced watts), at several points of time.

const START = new Date("2026-03-01T10:00:00Z");

const relative = {
  chargingProfileId: 5,
  connectorId: 1,
  stackLevel: 1,
  chargingProfilePurpose: ChargingProfilePurposeType.TxProfile,
  chargingProfileKind: ChargingProfileKindType.Relative,
  chargingRateUnit: ChargingRateUnitType.W,
  chargingSchedulePeriods: [
    { startPeriod: 0, limit: 9000 },
    { startPeriod: 600, limit: 6000 },
    { startPeriod: 1800, limit: 3000 },
  ],
};

describe("GetCompositeSchedule of a Relative profile during a transaction", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const ocppVersion of ["OCPP-1.6J", "OCPP-2.0.1"] as const) {
    it(`${ocppVersion}: the first period is the limit in force`, async () => {
      vi.setSystemTime(START);
      const cp = makeChargePoint({ ocppVersion, connectorCount: 1 });
      cp.configuration.applyChange(
        "SupportedFeatureProfiles",
        "Core,SmartCharging",
      );
      const connector = cp.getConnector(1)!;
      connector.beginTransaction({
        id: 1,
        connectorId: 1,
        tagId: "T",
        meterStart: 0,
        meterStop: null,
        startTime: new Date(START),
        stopTime: null,
        meterSent: false,
      });
      connector.addChargingProfile(relative as never);

      for (const elapsed of [0, 400, 900, 2000]) {
        vi.setSystemTime(new Date(START.getTime() + elapsed * 1000));
        const inForce = connector.scheduleConstraints().watts;
        let first: number | undefined;
        if (ocppVersion === "OCPP-1.6J") {
          const answer = new GetCompositeScheduleHandler().handle(
            { connectorId: 1, duration: 3600, chargingRateUnit: "W" } as never,
            { chargePoint: cp, logger: cp.logger } as never,
          );
          first = answer.chargingSchedule?.chargingSchedulePeriod[0]?.limit;
        } else {
          const answer = handleGetCompositeScheduleV201(
            { evseId: 1, duration: 3600, chargingRateUnit: "W" },
            { chargePoint: cp, logger: cp.logger, sendCall: () => undefined },
          );
          first = (
            answer.response as {
              schedule?: { chargingSchedulePeriod: { limit: number }[] };
            }
          ).schedule?.chargingSchedulePeriod[0]?.limit;
        }
        expect(first).toBe(inForce);
      }
    });
  }
});
