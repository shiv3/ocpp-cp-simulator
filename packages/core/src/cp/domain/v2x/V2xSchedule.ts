import { ChargingRateUnitType } from "../types/OcppTypes";
import {
  type ElectricalSettings,
  isPhaseRestriction,
  powerWattsForCurrent,
} from "../connector/ChargingCurve";
import { resolveScheduleLimitWatts } from "../connector/ChargingScheduleResolver";
import type { ActiveChargingProfile } from "../connector/ConnectorEvents";

/**
 * Bidirectional power transfer (OCPP 2.1 block Q, #1159): the part of a
 * charging schedule period the classic model does not carry, and how it
 * resolves to a signed setpoint for one instant.
 *
 * Sign convention, as in the specification: a `setpoint` is positive for
 * charging and negative for discharging, a `dischargeLimit` is zero or
 * negative, a `limit` is not negative (2.1 ChargingSchedulePeriodType).
 *
 * Protocol-agnostic: imports nothing from `ocpp/` or a transport.
 */

/** 2.1 OperationModeEnumType. */
export const V2X_OPERATION_MODES = [
  "Idle",
  "ChargingOnly",
  "CentralSetpoint",
  "ExternalSetpoint",
  "ExternalLimits",
  "CentralFrequency",
  "LocalFrequency",
  "LocalLoadBalancing",
] as const;
export type V2xOperationMode = (typeof V2X_OPERATION_MODES)[number];

/**
 * The operation modes a bidirectional EVSE of the simulator runs. Q01.FR.31
 * asks for at least ChargingOnly, CentralSetpoint and CentralFrequency; Idle
 * is a period without power. The external and local modes need a signal the
 * simulator does not have (an EMS, the grid frequency, an upstream meter).
 */
export const SUPPORTED_OPERATION_MODES: readonly V2xOperationMode[] = [
  "ChargingOnly",
  "CentralSetpoint",
  "CentralFrequency",
  "Idle",
];

/** The modes in which the station follows a `setpoint`. */
const SETPOINT_MODES: ReadonlySet<V2xOperationMode> = new Set([
  "CentralSetpoint",
  "CentralFrequency",
]);

/**
 * The 2.1 fields of one schedule period, in the schedule's
 * `chargingRateUnit`, as the CSMS sent them. The period's classic `limit`
 * (the import cap every other reader uses) is derived from them with
 * {@link importLimitOf}.
 */
export interface V2xPeriodTerm {
  operationMode: V2xOperationMode;
  /** The `limit` of the wire period; absent when it carried none. */
  limit?: number;
  /** Negative for discharging. */
  setpoint?: number;
  /** Zero or negative. */
  dischargeLimit?: number;
}

/** What the hardware of one connector can do in the discharge direction. */
export interface BidirectionalCapability {
  /** The most the EVSE takes out of a vehicle, in watts (> 0). */
  readonly maxDischargePowerW: number;
  /** The DER control types the EVSE supports (2.1 DERControlEnumType, as in
   *  `DCDERCtrlr.ModesSupported`). Absent or empty: no DER control. */
  readonly derControls?: readonly string[];
}

/** What the vehicle can do in the discharge direction (`EVSettings`). */
export interface VehicleBidirectional {
  /** The most the vehicle gives back, in kilowatts (> 0). */
  maxDischargePowerKw: number;
  /** The state of charge in percent at or under which the vehicle stops
   *  discharging. Absent means 0. */
  minSocPercent?: number;
}

/**
 * The import cap of a V2X period in the schedule's unit: what the classic
 * `limit` of the period is set to.
 *
 * - ChargingOnly: its `limit` (the caller refuses a period without one).
 * - A setpoint mode: the setpoint when it charges, capped by `limit`
 *   (V2X.03); zero when it discharges or is zero.
 * - Idle: zero.
 */
export function importLimitOf(term: V2xPeriodTerm): number {
  if (term.operationMode === "ChargingOnly") return term.limit ?? 0;
  if (!SETPOINT_MODES.has(term.operationMode)) return 0;
  const setpoint = term.setpoint ?? 0;
  if (setpoint <= 0) return 0;
  return term.limit === undefined ? setpoint : Math.min(setpoint, term.limit);
}

/** The V2X side of a schedule at one instant, in watts. */
export interface ResolvedV2x {
  operationMode: V2xOperationMode;
  /** The setpoint in force, signed: positive charges, negative discharges.
   *  Capped to `limit` and `dischargeLimit` (V2X.03, V2X.04). `null` in a
   *  mode without a setpoint (ChargingOnly). */
  setpointW: number | null;
  /** The power the schedule asks the vehicle to give back, not negative. */
  dischargeRequestW: number;
  profileId: number;
}

function toWatts(
  value: number,
  unit: ChargingRateUnitType,
  numberPhases: number | undefined,
  electrical: ElectricalSettings | undefined,
): number {
  if (unit === ChargingRateUnitType.W) return value;
  const phases = isPhaseRestriction(numberPhases) ? numberPhases : undefined;
  const magnitude = Math.abs(value);
  // The same A to W conversion as a limit's (`ChargingScheduleResolver`).
  const watts = electrical
    ? powerWattsForCurrent(magnitude, electrical, phases)
    : magnitude * 230 * (phases ?? 3);
  return value < 0 ? -watts : watts;
}

/**
 * The V2X term of `profile` at `now`, or `null` when the profile is not in
 * effect or its active period is a classic one. Reads the same period the
 * limit resolver reads (`resolveScheduleLimitWatts`), so the import cap and
 * the setpoint always describe one period.
 */
export function resolveV2x(
  profile: ActiveChargingProfile | null,
  transactionStart: Date | null,
  now: Date,
  electrical?: ElectricalSettings,
): ResolvedV2x | null {
  const resolved = resolveScheduleLimitWatts(
    profile,
    transactionStart,
    now,
    electrical,
  );
  if (!profile || resolved.periodIndex === null) return null;
  const period = profile.chargingSchedulePeriods[resolved.periodIndex];
  const term = period.v2x;
  if (!term) return null;
  const watts = (value: number): number =>
    toWatts(value, profile.chargingRateUnit, period.numberPhases, electrical);

  if (term.operationMode === "Idle") {
    return {
      operationMode: "Idle",
      setpointW: 0,
      dischargeRequestW: 0,
      profileId: profile.chargingProfileId,
    };
  }
  if (!SETPOINT_MODES.has(term.operationMode) || term.setpoint === undefined) {
    return {
      operationMode: term.operationMode,
      setpointW: null,
      dischargeRequestW: 0,
      profileId: profile.chargingProfileId,
    };
  }
  let setpointW = watts(term.setpoint);
  if (setpointW > 0 && term.limit !== undefined) {
    setpointW = Math.min(setpointW, watts(term.limit));
  }
  if (setpointW < 0 && term.dischargeLimit !== undefined) {
    setpointW = Math.max(setpointW, watts(term.dischargeLimit));
  }
  return {
    operationMode: term.operationMode,
    setpointW,
    dischargeRequestW: setpointW < 0 ? -setpointW : 0,
    profileId: profile.chargingProfileId,
  };
}

/** Why `value` is not a usable `bidirectional` capability, or `null`. */
export function bidirectionalCapabilityProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "bidirectional must be an object";
  }
  const { maxDischargePowerW, derControls } = value as Record<string, unknown>;
  if (
    typeof maxDischargePowerW !== "number" ||
    !Number.isFinite(maxDischargePowerW) ||
    maxDischargePowerW <= 0
  ) {
    return "bidirectional.maxDischargePowerW must be a positive number of watts";
  }
  if (
    derControls !== undefined &&
    !(
      Array.isArray(derControls) &&
      derControls.every((c) => typeof c === "string")
    )
  ) {
    return "bidirectional.derControls must be an array of strings";
  }
  return null;
}

/** The vehicle's discharge side when it is usable, else `null`. */
export function vehicleBidirectionalOf(
  settings: { bidirectional?: VehicleBidirectional } | undefined,
): { maxW: number; minSocPercent: number } | null {
  const b = settings?.bidirectional;
  if (!b || typeof b !== "object") return null;
  const kw = b.maxDischargePowerKw;
  if (typeof kw !== "number" || !Number.isFinite(kw) || kw <= 0) return null;
  const floor = b.minSocPercent;
  return {
    maxW: kw * 1000,
    minSocPercent:
      typeof floor === "number" && Number.isFinite(floor)
        ? Math.min(100, Math.max(0, floor))
        : 0,
  };
}
