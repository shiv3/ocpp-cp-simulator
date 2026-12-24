import type { ActiveChargingProfile } from "./Connector";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  RecurrencyKindType,
} from "../types/OcppTypes";

// A 2.0.1 / 2.1 `ChargingProfileType` as the station receives it, mapped to
// the domain profile and checked against the K01 rules. Shared by
// SetChargingProfile (K01) and the `chargingProfile` of RequestStartTransaction
// (F01.FR.08-11, K05), so both install and refuse a profile the same way.

const REPRESENTABLE_PERIOD_KEYS = new Set([
  "startPeriod",
  "limit",
  "numberPhases",
  "phaseToUse",
  "customData",
]);

export type IncomingChargingProfile = {
  id: number;
  stackLevel: number;
  chargingProfilePurpose: string;
  chargingProfileKind: string;
  transactionId?: string;
  recurrencyKind?: string;
  validFrom?: string;
  validTo?: string;
  chargingSchedule?: IncomingChargingSchedule[];
};

type IncomingChargingSchedule = {
  startSchedule?: string;
  duration?: number;
  chargingRateUnit: string;
  chargingSchedulePeriod?: IncomingChargingSchedulePeriod[];
};

type IncomingChargingSchedulePeriod = {
  startPeriod: number;
  limit?: unknown;
  numberPhases?: number;
  [key: string]: unknown;
};

export function purposeToDomain(
  purpose: string,
): ChargingProfilePurposeType | null {
  switch (purpose) {
    case "ChargingStationMaxProfile":
      return ChargingProfilePurposeType.ChargePointMaxProfile;
    case "TxDefaultProfile":
      return ChargingProfilePurposeType.TxDefaultProfile;
    case "TxProfile":
      return ChargingProfilePurposeType.TxProfile;
    default:
      return null;
  }
}

function kindToDomain(kind: string): ChargingProfileKindType | null {
  switch (kind) {
    case "Absolute":
      return ChargingProfileKindType.Absolute;
    case "Recurring":
      return ChargingProfileKindType.Recurring;
    case "Relative":
      return ChargingProfileKindType.Relative;
    default:
      return null;
  }
}

function rateUnitToDomain(unit: string): ChargingRateUnitType | null {
  switch (unit) {
    case "W":
      return ChargingRateUnitType.W;
    case "A":
      return ChargingRateUnitType.A;
    default:
      return null;
  }
}

function recurrencyToDomain(
  recurrencyKind: string | undefined,
): RecurrencyKindType | null | undefined {
  switch (recurrencyKind) {
    case undefined:
      return undefined;
    case "Daily":
      return RecurrencyKindType.Daily;
    case "Weekly":
      return RecurrencyKindType.Weekly;
    default:
      return null;
  }
}

function isDomainRepresentablePeriod(period: unknown): boolean {
  if (period === null || typeof period !== "object") return false;
  const candidate = period as IncomingChargingSchedulePeriod;
  if (typeof candidate.limit !== "number") return false;
  return Object.keys(candidate).every((key) =>
    REPRESENTABLE_PERIOD_KEYS.has(key),
  );
}

export function v201ProfileToDomain(
  chargingProfile: IncomingChargingProfile,
  /** The domain connector that holds it (`profileHolderId`). */
  connectorId: number,
): ActiveChargingProfile | null {
  const purpose = purposeToDomain(chargingProfile.chargingProfilePurpose);
  const kind = kindToDomain(chargingProfile.chargingProfileKind);
  if (!purpose || !kind) return null;

  const recurrencyKind = recurrencyToDomain(chargingProfile.recurrencyKind);
  if (recurrencyKind === null) return null;
  if (kind === ChargingProfileKindType.Recurring && !recurrencyKind) {
    return null;
  }

  const schedule = chargingProfile.chargingSchedule?.[0];
  if (!schedule) return null;

  const rateUnit = rateUnitToDomain(schedule.chargingRateUnit);
  if (!rateUnit) return null;

  const periods = schedule.chargingSchedulePeriod;
  if (!periods || periods.length === 0) return null;
  if (!periods.every(isDomainRepresentablePeriod)) return null;

  return {
    chargingProfileId: chargingProfile.id,
    connectorId,
    stackLevel: chargingProfile.stackLevel,
    chargingProfilePurpose: purpose,
    chargingProfileKind: kind,
    chargingRateUnit: rateUnit,
    recurrencyKind,
    // Validity window and schedule anchor stay apart (K01.FR.30, K01.FR.36,
    // K01.FR.37): `validFrom` / `validTo` bound when the profile may apply,
    // `startSchedule` is where the periods count from.
    validFrom: chargingProfile.validFrom,
    validTo: chargingProfile.validTo,
    startSchedule: schedule.startSchedule,
    // K01.FR.11-13: the schedule ends after `duration` seconds; a period
    // starting at or after it is never executed.
    ...(schedule.duration !== undefined && { duration: schedule.duration }),
    chargingSchedulePeriods: periods.map((period) => ({
      startPeriod: period.startPeriod,
      limit: period.limit as number,
      numberPhases: period.numberPhases,
    })),
  };
}

/**
 * The K01 rules a profile has to meet to be executable, as the reason code to
 * reject with, or null. The station has no ISO 15118 session (it never sends
 * NotifyEVChargingNeeds) and does not support AC phase switching
 * (`ACPhaseSwitchingSupported` is not implemented).
 *
 * - K01.FR.34: only one `chargingSchedule`.
 * - K01.FR.31: the first period starts at 0.
 * - K01.FR.35: periods in increasing `startPeriod` order; an equal
 *   `startPeriod` leaves the limit of that instant undefined.
 * - K01.FR.48: `phaseToUse` on an EVSE that cannot switch phases is Rejected
 *   (`InvalidSchedule` recommended).
 * - K01.FR.38: a `ChargingStationMaxProfile` is never `Relative`.
 *
 * K01.FR.40 / K01.FR.41 (`startSchedule` present for Absolute / Recurring,
 * absent for Relative) are not checked: an Absolute schedule without
 * `startSchedule` counts from `validFrom` or the transaction start
 * (docs/concepts/smart-charging.md).
 */
export function profileRejection(
  incoming: IncomingChargingProfile,
): string | null {
  if (
    incoming.chargingProfilePurpose === "ChargingStationMaxProfile" &&
    incoming.chargingProfileKind === "Relative"
  ) {
    return "InvalidProfile";
  }
  const schedules = incoming.chargingSchedule ?? [];
  if (schedules.length > 1) return "InvalidSchedule";
  const periods = schedules[0]?.chargingSchedulePeriod ?? [];
  if (periods.length > 0 && periods[0].startPeriod !== 0) {
    return "InvalidSchedule";
  }
  for (let i = 1; i < periods.length; i++) {
    if (!(periods[i].startPeriod > periods[i - 1].startPeriod)) {
      return "InvalidSchedule";
    }
  }
  if (periods.some((period) => period.phaseToUse !== undefined)) {
    return "InvalidSchedule";
  }
  return null;
}
