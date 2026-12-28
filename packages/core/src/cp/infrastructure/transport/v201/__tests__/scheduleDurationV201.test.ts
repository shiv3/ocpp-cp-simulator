import { describe, expect, it } from "vitest";
import type { GetCompositeScheduleResponse as GetCompositeScheduleResponseV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import { resolveScheduleLimitWatts } from "../../../../domain/connector/ChargingScheduleResolver";
import { DefaultBootNotification } from "../../../../domain/types/OcppTypes";
import type { V201InboundContext } from "../inboundRegistryV201";
import {
  handleGetChargingProfilesV201,
  handleGetCompositeScheduleV201,
  handleSetChargingProfileV201,
} from "../smartChargingV201";

const START = "2026-11-09T00:00:00Z";

/**
 * K01.FR.11 / K01.FR.12 / K01.FR.13: `chargingSchedule.duration` ends the
 * schedule; a period starting at or after it is never executed, and the
 * station falls back to the next profile once it has elapsed.
 */
function station(version: "OCPP-2.0.1" | "OCPP-2.1") {
  const chargePoint = createChargePoint(
    "CP-SCHEDULE-DURATION",
    DefaultBootNotification,
    1,
    "ws://stub",
    null,
    null,
    null,
    {},
    [],
    version,
    {},
  );
  const reports: Record<string, unknown>[] = [];
  const ctx = {
    chargePoint,
    logger: chargePoint.logger,
    sendCall: (_action: string, payload: Record<string, unknown>) =>
      void reports.push(payload),
  } as unknown as V201InboundContext;
  const set = (
    id: number,
    stackLevel: number,
    schedule: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) =>
    handleSetChargingProfileV201(
      {
        evseId: 1,
        chargingProfile: {
          id,
          stackLevel,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Absolute",
          ...extra,
          chargingSchedule: [
            { id, chargingRateUnit: "W", startSchedule: START, ...schedule },
          ],
        },
      },
      ctx,
    ).response;
  const limitAt = (iso: string) => {
    const now = new Date(iso);
    return resolveScheduleLimitWatts(
      chargePoint.getConnector(1)!.getActiveChargingProfile(now),
      new Date(START),
      now,
    ).watts;
  };
  const report = () => {
    reports.length = 0;
    handleGetChargingProfilesV201(
      { requestId: 1, chargingProfile: {} },
      ctx,
    ).afterResult?.();
    return reports[0].chargingProfile as {
      id: number;
      chargingSchedule: { duration?: number }[];
    }[];
  };
  const composite = () =>
    handleGetCompositeScheduleV201({ evseId: 1, duration: 600 }, ctx)
      .response as GetCompositeScheduleResponseV201;
  return { set, limitAt, report, composite };
}

describe.each(["OCPP-2.0.1", "OCPP-2.1"] as const)(
  "%s ChargingSchedule.duration (K01.FR.11-13)",
  (version) => {
    const withDuration = (s: ReturnType<typeof station>) => {
      s.set(1, 1, {
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 11040 }],
      });
      return s.set(2, 2, {
        duration: 100,
        chargingSchedulePeriod: [
          { startPeriod: 0, limit: 5000 },
          { startPeriod: 200, limit: 1 },
        ],
      });
    };

    it("ends the schedule after its duration and falls back to the lower stack level", () => {
      const s = station(version);
      expect(withDuration(s)).toEqual({ status: "Accepted" });
      expect(s.limitAt("2026-11-09T00:00:50Z")).toBe(5000);
      expect(s.limitAt("2026-11-09T00:01:41Z")).toBe(11040);
      // K01.FR.11: the period at 200 s is past the duration, never executed.
      expect(s.limitAt("2026-11-09T00:03:30Z")).toBe(11040);
    });

    it("reports the duration back in GetChargingProfiles", () => {
      const s = station(version);
      withDuration(s);
      const byId = new Map(s.report().map((p) => [p.id, p]));
      expect(byId.get(2)!.chargingSchedule[0].duration).toBe(100);
      expect(byId.get(1)!.chargingSchedule[0]).not.toHaveProperty("duration");
    });

    it("leaves an expired schedule out of the composite schedule", () => {
      const s = station(version);
      withDuration(s);
      // START is in the past: profile 2 has ended, only profile 1 applies.
      const periods = s.composite().schedule?.chargingSchedulePeriod ?? [];
      expect(periods.map((p) => p.limit)).toEqual([11040]);
    });
  },
);
