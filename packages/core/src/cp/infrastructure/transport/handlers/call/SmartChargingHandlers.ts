/**
 * OCPP 1.6J Smart Charging Handlers
 *
 * Implements §5.10 SetChargingProfile, §5.4 ClearChargingProfile, and
 * §5.7 GetCompositeSchedule against the connector / charge-point profile
 * stores. Composite calculation walks the merged Tx-layer + station max
 * profile via `buildCompositeWattsSchedule`.
 *
 * Departures from spec that remain (intentionally out of scope here):
 *
 * - `connectorId=0` GetCompositeSchedule returns the highest-draw single
 *   connector composite, not the sum across simultaneous transactions.
 *   The simulator typically drives one connector at a time, so summing
 *   would mostly produce the same result as the per-connector view.
 * - GetCompositeSchedule restates each winning period in its own unit, with
 *   the joint phase count as `numberPhases`; a request for the other unit
 *   converts W↔A at 230 V on that joint count (3 when no profile restricts
 *   it), not on the connector's electrical model (#323).
 */

import { OCPPErrorCodeV16 } from "@ocpp-cp-simulator/ocpp/index";
import { HandlerCallError } from "../HandlerCallError";
import { stationNow } from "../../stationNow";
import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type {
  ClearChargingProfileRequest as ClearChargingProfileRequestV16,
  ClearChargingProfileResponse as ClearChargingProfileResponseV16,
  GetCompositeScheduleRequest as GetCompositeScheduleRequestV16,
  GetCompositeScheduleResponse as GetCompositeScheduleResponseV16,
  SetChargingProfileRequest as SetChargingProfileRequestV16,
  SetChargingProfileResponse as SetChargingProfileResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import type {
  ActiveChargingProfile,
  Connector,
} from "../../../../domain/connector/Connector";
import {
  OCPPStatus,
  ChargingProfilePurposeType,
  ChargingProfileKindType,
  ChargingRateUnitType,
  RecurrencyKindType,
} from "../../../../domain/types/OcppTypes";
import { LogType } from "../../../../shared/Logger";
import { profileRefusal } from "../../../../domain/charge-point/smartChargingPolicy";
import { isUnknownConnector } from "./OtherCallHandlers";
import { upsertProfile } from "../../../../domain/charge-point/ChargingProfileStore";
import { resumeAfterEvseSuspension } from "../../../../domain/charge-point/resumeAfterEvseSuspension";
import {
  buildCompositeWattsSchedule,
  compositeTransactionStart,
  compositeLimitInUnit,
} from "../../../../domain/connector/ChargingScheduleResolver";

/** A Smart Charging key (§9.4) as the station has it now: a scenario or the
 *  operator may have changed it, so the defaults are only the fallback. */
function getIntegerConfigValue(
  chargePoint: HandlerContext["chargePoint"],
  keyName: string,
  fallback: number,
): number {
  return chargePoint.configuration.getInteger(keyName) ?? fallback;
}

// ts-ocpp@2.7.3 inlines the charging-profile object inside
// `SetChargingProfileRequest` rather than exporting a named ChargingProfile
// type. Alias the inline shape so the validator can keep using a tight
// parameter type.
type CsChargingProfile = SetChargingProfileRequestV16["csChargingProfiles"];

/**
 * Validate charging profile against OCPP 1.6 spec and configuration.
 */
function validateChargingProfile(
  profile: CsChargingProfile,
  connectorId: number,
  context: HandlerContext,
): { valid: boolean; reason?: string } {
  const maxStackLevel = getIntegerConfigValue(
    context.chargePoint,
    "ChargeProfileMaxStackLevel",
    10,
  );
  if (profile.stackLevel > maxStackLevel) {
    return {
      valid: false,
      reason: `stackLevel ${profile.stackLevel} exceeds max ${maxStackLevel}`,
    };
  }

  if (
    !Object.values(ChargingProfileKindType).includes(
      profile.chargingProfileKind as ChargingProfileKindType,
    )
  ) {
    return {
      valid: false,
      reason: `Invalid chargingProfileKind: ${profile.chargingProfileKind}`,
    };
  }

  if (
    !Object.values(ChargingProfilePurposeType).includes(
      profile.chargingProfilePurpose as ChargingProfilePurposeType,
    )
  ) {
    return {
      valid: false,
      reason: `Invalid chargingProfilePurpose: ${profile.chargingProfilePurpose}`,
    };
  }

  // §5.10 / §3.13.3: TxProfile is tied to a specific transaction —
  // installing one at connectorId=0 makes no sense.
  if (
    profile.chargingProfilePurpose === ChargingProfilePurposeType.TxProfile &&
    connectorId === 0
  ) {
    return {
      valid: false,
      reason: "TxProfile not allowed on connectorId 0",
    };
  }
  // Mirror of the above for ChargePointMaxProfile: it MUST be installed
  // at the CP level. A real CP would reject; we surface the same error.
  if (
    profile.chargingProfilePurpose ===
      ChargingProfilePurposeType.ChargePointMaxProfile &&
    connectorId !== 0
  ) {
    return {
      valid: false,
      reason: "ChargePointMaxProfile must be installed on connectorId 0",
    };
  }

  if (profile.chargingProfileKind === ChargingProfileKindType.Recurring) {
    if (!profile.recurrencyKind) {
      return {
        valid: false,
        reason: "recurrencyKind required for Recurring profile",
      };
    }
    if (
      !Object.values(RecurrencyKindType).includes(
        profile.recurrencyKind as RecurrencyKindType,
      )
    ) {
      return {
        valid: false,
        reason: `Invalid recurrencyKind: ${profile.recurrencyKind}`,
      };
    }
  }

  if (
    !Object.values(ChargingRateUnitType).includes(
      profile.chargingSchedule.chargingRateUnit as ChargingRateUnitType,
    )
  ) {
    return {
      valid: false,
      reason: `Invalid chargingRateUnit: ${profile.chargingSchedule.chargingRateUnit}`,
    };
  }

  const periods = profile.chargingSchedule.chargingSchedulePeriod;
  if (!periods || periods.length === 0) {
    return {
      valid: false,
      reason: "At least one chargingSchedulePeriod required",
    };
  }

  // §9.4.2: the units the station takes ('Current' = A, 'Power' = W).
  const allowedUnits = context.chargePoint.configuration.getArray(
    "ChargingScheduleAllowedChargingRateUnit",
  );
  const unitName =
    profile.chargingSchedule.chargingRateUnit === ChargingRateUnitType.A
      ? "Current"
      : "Power";
  if (allowedUnits !== undefined && !allowedUnits.includes(unitName)) {
    return {
      valid: false,
      reason: `chargingRateUnit ${profile.chargingSchedule.chargingRateUnit} is not in ChargingScheduleAllowedChargingRateUnit`,
    };
  }

  // §9.4.3: "Maximum number of periods that may be defined per
  // ChargingSchedule".
  const maxPeriods = getIntegerConfigValue(
    context.chargePoint,
    "ChargingScheduleMaxPeriods",
    24,
  );
  if (periods.length > maxPeriods) {
    return {
      valid: false,
      reason: `${periods.length} chargingSchedulePeriods exceed ChargingScheduleMaxPeriods ${maxPeriods}`,
    };
  }

  // Errata 3.45 / 3.70: "The startPeriod of the first ChargingSchedulePeriod
  // in a ChargingSchedule SHALL always be 0".
  if (periods[0].startPeriod !== 0) {
    return {
      valid: false,
      reason: `first chargingSchedulePeriod starts at ${periods[0].startPeriod}, not 0`,
    };
  }
  // §7.14: a startPeriod "also defines the stop time of the previous
  // period", so each one must come after the one before.
  for (let i = 1; i < periods.length; i++) {
    if (periods[i].startPeriod <= periods[i - 1].startPeriod) {
      return {
        valid: false,
        reason: `chargingSchedulePeriod startPeriod ${periods[i].startPeriod} does not follow ${periods[i - 1].startPeriod}`,
      };
    }
  }

  return { valid: true };
}

/**
 * §9.4.5 MaxChargingProfilesInstalled: "Maximum number of Charging profiles
 * installed at a time", over the station store and every connector. The
 * profiles `profile` replaces (same id, or same stackLevel and purpose, in
 * its scope) do not count. `null` when it fits.
 */
function exceedsMaxInstalled(
  profile: ActiveChargingProfile,
  context: HandlerContext,
): string | null {
  const max = getIntegerConfigValue(
    context.chargePoint,
    "MaxChargingProfilesInstalled",
    16,
  );
  const cp = context.chargePoint;
  const scope =
    profile.connectorId === 0
      ? cp.stationProfiles.all()
      : (cp.getConnector(profile.connectorId)?.chargingProfiles ?? []);
  const total =
    cp.stationProfiles.all().length +
    [...cp.connectors.values()].reduce(
      (n, c) => n + c.chargingProfiles.length,
      0,
    );
  const scopeAfter = upsertProfile(scope, profile, {
    replaceSameSlot: true,
  }).profiles.length;
  const after = total - scope.length + scopeAfter;
  return after > max
    ? `${after} installed profiles would exceed MaxChargingProfilesInstalled ${max}`
    : null;
}

function isCurrentlyPaused(
  connector: Connector,
  chargePoint: HandlerContext["chargePoint"],
): boolean {
  // A limit the station accepts but does not apply pauses nothing.
  if (chargePoint.stationProfiles.policy?.applyLimit === "acceptedNotApplied") {
    return false;
  }
  const active = connector.getActiveChargingProfile();
  if (!active) return false;
  return active.chargingSchedulePeriods.every((p) => p.limit === 0);
}

function applyProfileStatus(
  connector: Connector,
  chargePoint: HandlerContext["chargePoint"],
): void {
  const paused = isCurrentlyPaused(connector, chargePoint);
  if (paused && connector.status === OCPPStatus.Charging) {
    chargePoint.updateConnectorStatus(connector.id, OCPPStatus.SuspendedEVSE);
  } else if (
    !paused &&
    connector.status === OCPPStatus.SuspendedEVSE &&
    !connector.energyHeld &&
    connector.transaction != null
  ) {
    resumeAfterEvseSuspension(chargePoint, connector);
  }
}

/**
 * Without the SmartCharging feature profile in `SupportedFeatureProfiles` the
 * station does not know the smart-charging messages at all: OCPP-J 1.6 §4.2.3
 * `NotSupported`, not a Rejected status (#594). Shared by SetChargingProfile,
 * ClearChargingProfile and GetCompositeSchedule.
 */
function requireSmartCharging(context: HandlerContext, action: string): void {
  if (context.chargePoint.configuration.smartChargingSupported()) return;
  context.logger.warn(
    `${action}: SmartCharging is not in SupportedFeatureProfiles → NotSupported`,
    LogType.OCPP,
  );
  throw new HandlerCallError(
    OCPPErrorCodeV16.NotSupported,
    "SmartCharging is not supported",
  );
}

/**
 * §5.10 SetChargingProfile.req
 *
 * Replacement: a profile with the same `chargingProfileId`, or with the same
 * `stackLevel` and `chargingProfilePurpose`, on the same connector (or the
 * station store) replaces the installed one. TxProfile preconditions: the
 * connector has an active transaction and `transactionId`, when given, is its
 * id, else `Rejected`. Without SmartCharging in `SupportedFeatureProfiles`
 * the answer is CALLERROR `NotSupported`; so it is for ClearChargingProfile and
 * GetCompositeSchedule.
 *
 * Routing:
 *   - `connectorId = 0` → ChargePoint.stationProfiles (single station copy)
 *   - `connectorId > 0` → that Connector's profile array
 *
 * Spec-compliant precedence (TxProfile > TxDefaultProfile, station vs
 * connector defaults, ChargePointMaxProfile min-merge) is enforced
 * downstream by Connector.getActiveChargingProfile + the resolver.
 */
export class SetChargingProfileHandler implements CallHandler<
  SetChargingProfileRequestV16,
  SetChargingProfileResponseV16
> {
  handle(
    payload: SetChargingProfileRequestV16,
    context: HandlerContext,
  ): SetChargingProfileResponseV16 {
    const { connectorId, csChargingProfiles } = payload;

    requireSmartCharging(context, "SetChargingProfile");

    // Errata 3.39: "If an invalid value for connectorId is used in
    // SetChargingProfile.req, then the Charge Point SHALL respond with RPC
    // Framework CALLERROR: PropertyConstraintViolation".
    if (connectorId < 0 || isUnknownConnector(context, connectorId)) {
      context.logger.warn(
        `SetChargingProfile: connector ${connectorId} does not exist → PropertyConstraintViolation`,
        LogType.OCPP,
      );
      throw new HandlerCallError(
        OCPPErrorCodeV16.PropertyConstraintViolation,
        `connectorId ${connectorId} does not exist`,
      );
    }

    context.logger.info(
      `SetChargingProfile received for connector ${connectorId}: profileId=${csChargingProfiles.chargingProfileId}, purpose=${csChargingProfiles.chargingProfilePurpose}, stackLevel=${csChargingProfiles.stackLevel}`,
      LogType.OCPP,
    );

    const validation = validateChargingProfile(
      csChargingProfiles,
      connectorId,
      context,
    );
    if (!validation.valid) {
      context.logger.warn(
        `SetChargingProfile rejected: ${validation.reason}`,
        LogType.OCPP,
      );
      return { status: "Rejected" };
    }

    // `chargerCapabilities.smartCharging`: what this station takes at all.
    const refusal = profileRefusal(context.chargePoint.stationProfiles.policy, {
      stackLevel: csChargingProfiles.stackLevel,
      chargingProfilePurpose: csChargingProfiles.chargingProfilePurpose,
      chargingProfileKind: csChargingProfiles.chargingProfileKind,
      chargingRateUnit: csChargingProfiles.chargingSchedule.chargingRateUnit,
    });
    if (refusal) {
      context.logger.warn(
        `SetChargingProfile rejected: ${refusal.message}`,
        LogType.OCPP,
      );
      return { status: "Rejected" };
    }

    // §3.13.3 / SetChargingProfile.req: a TxProfile belongs to the transaction
    // running on its connector. With no transaction there is nothing to bind
    // it to, and a transactionId that is not the active one names another
    // transaction; both are Rejected (#594).
    if (
      csChargingProfiles.chargingProfilePurpose ===
      ChargingProfilePurposeType.TxProfile
    ) {
      const connector = context.chargePoint.getConnector(connectorId);
      // A closed transaction can stay attached (stopTime set; older snapshots
      // restore one): only a running one counts.
      const transaction = connector?.hasRunningTransaction
        ? connector.transaction
        : null;
      if (!transaction) {
        context.logger.warn(
          `SetChargingProfile rejected: TxProfile but connector ${connectorId} has no active transaction`,
          LogType.OCPP,
        );
        return { status: "Rejected" };
      }
      const requested = csChargingProfiles.transactionId;
      if (requested != null && requested !== transaction.id) {
        context.logger.warn(
          `SetChargingProfile rejected: TxProfile transactionId ${requested} is not the active transaction ${transaction.id}`,
          LogType.OCPP,
        );
        return { status: "Rejected" };
      }
    }

    const periods = csChargingProfiles.chargingSchedule.chargingSchedulePeriod;
    const profile = {
      chargingProfileId: csChargingProfiles.chargingProfileId,
      connectorId,
      stackLevel: csChargingProfiles.stackLevel,
      chargingProfilePurpose:
        csChargingProfiles.chargingProfilePurpose as ChargingProfilePurposeType,
      chargingProfileKind:
        csChargingProfiles.chargingProfileKind as ChargingProfileKindType,
      chargingRateUnit: csChargingProfiles.chargingSchedule
        .chargingRateUnit as ChargingRateUnitType,
      recurrencyKind: csChargingProfiles.recurrencyKind as
        RecurrencyKindType | undefined,
      validFrom: csChargingProfiles.validFrom,
      validTo: csChargingProfiles.validTo,
      startSchedule: csChargingProfiles.chargingSchedule.startSchedule,
      duration: csChargingProfiles.chargingSchedule.duration,
      minChargingRate: csChargingProfiles.chargingSchedule.minChargingRate,
      chargingSchedulePeriods: periods,
    };

    const overLimit = exceedsMaxInstalled(profile, context);
    if (overLimit) {
      context.logger.warn(
        `SetChargingProfile rejected: ${overLimit}`,
        LogType.OCPP,
      );
      return { status: "Rejected" };
    }

    if (
      !context.chargePoint.applyChargingProfile(
        profile,
        "SetChargingProfile",
        // §3.13.2: the same stackLevel and purpose replaces, as the same id.
        { replaceSameSlot: true },
      )
    ) {
      context.logger.warn(`Connector ${connectorId} not found`, LogType.OCPP);
      return { status: "Rejected" };
    }
    if (connectorId === 0) {
      // Status re-eval on every connector — a new station-wide profile
      // may flip a Charging connector to SuspendedEVSE (or vice versa).
      context.chargePoint.connectors.forEach((c: Connector) =>
        applyProfileStatus(c, context.chargePoint),
      );
      context.logger.info(
        `Installed station profile #${profile.chargingProfileId} (${profile.chargingProfilePurpose})`,
        LogType.OCPP,
      );
    } else {
      const connector = context.chargePoint.getConnector(connectorId);
      if (connector) applyProfileStatus(connector, context.chargePoint);
      context.logger.info(
        `Applied charging profile #${profile.chargingProfileId} to connector ${connectorId}`,
        LogType.OCPP,
      );
    }
    return { status: "Accepted" };
  }
}

/**
 * §5.5 ClearChargingProfile.req, §6.13, §7.21
 *
 * Matching (errata 3.25, 3.26):
 *
 *   - `id` present → that profile, wherever it is installed (station store or
 *     any connector); every other field is ignored.
 *   - Otherwise the given `connectorId`, `chargingProfilePurpose` and
 *     `stackLevel` all have to match (logical AND); none given clears all.
 *     `connectorId` absent searches the station store and every connector,
 *     `0` the station store only, `> 0` that one connector.
 *
 * Answers `Unknown` ("No Charging Profile(s) were found matching the
 * request", §7.21) when nothing was removed, `Accepted` otherwise.
 */
export class ClearChargingProfileHandler implements CallHandler<
  ClearChargingProfileRequestV16,
  ClearChargingProfileResponseV16
> {
  handle(
    payload: ClearChargingProfileRequestV16,
    context: HandlerContext,
  ): ClearChargingProfileResponseV16 {
    requireSmartCharging(context, "ClearChargingProfile");

    context.logger.info(
      `ClearChargingProfile received: id=${payload.id}, connectorId=${payload.connectorId}, purpose=${payload.chargingProfilePurpose}, stackLevel=${payload.stackLevel}`,
      LogType.OCPP,
    );

    // An id overrides every other field (errata 3.26).
    const byId = payload.id != null;
    const criteria = byId
      ? { profileId: payload.id }
      : {
          purpose: payload.chargingProfilePurpose as
            ChargingProfilePurposeType | undefined,
          stackLevel: payload.stackLevel,
        };
    const cleared = context.chargePoint.clearChargingProfiles(
      byId ? undefined : (payload.connectorId ?? undefined),
      criteria,
      "ClearChargingProfile",
    );

    for (const { connectorId, profiles } of cleared) {
      if (connectorId === 0) {
        context.logger.info(
          `Cleared ${profiles.length} station-level profile(s)`,
          LogType.OCPP,
        );
        // A station profile change may flip Charging/SuspendedEVSE on
        // any connector currently in a transaction.
        context.chargePoint.connectors.forEach((c: Connector) =>
          applyProfileStatus(c, context.chargePoint),
        );
        continue;
      }
      context.logger.info(
        `Cleared ${profiles.length} profile(s) from connector ${connectorId}`,
        LogType.OCPP,
      );
      const connector = context.chargePoint.getConnector(connectorId);
      if (connector) applyProfileStatus(connector, context.chargePoint);
    }

    if (cleared.length === 0) {
      context.logger.info(
        "No profiles matched the clearing criteria",
        LogType.OCPP,
      );
      return { status: "Unknown" };
    }
    return { status: "Accepted" };
  }
}

/**
 * §5.7 GetCompositeSchedule.req
 *
 * Builds a composite of (connector Tx-layer profile, ChargePointMaxProfile)
 * over the requested `duration`. When no profile limits any part of the
 * window, a connector configured with a maximum delivery power answers that
 * limit; otherwise the station has no schedule to report and answers
 * `Rejected`: a ChargingSchedule carries at least one period (§7.13, #1600).
 *
 * `connectorId = 0` returns the composite considering only
 * ChargePointMaxProfile (the simulator does not track parallel
 * transactions for total-power roll-up).
 */
export class GetCompositeScheduleHandler implements CallHandler<
  GetCompositeScheduleRequestV16,
  GetCompositeScheduleResponseV16
> {
  handle(
    payload: GetCompositeScheduleRequestV16,
    context: HandlerContext,
  ): GetCompositeScheduleResponseV16 {
    requireSmartCharging(context, "GetCompositeSchedule");

    const { connectorId, duration, chargingRateUnit } = payload;

    context.logger.info(
      `GetCompositeSchedule received: connectorId=${connectorId}, duration=${duration}, unit=${chargingRateUnit}`,
      LogType.OCPP,
    );

    let txProfile = null as ReturnType<
      Connector["getActiveChargingProfile"]
    > | null;
    let transactionStart: Date | null = compositeTransactionStart(
      context.chargePoint.connectors.values(),
      true,
    );
    let chargerMaxW: number | undefined;
    if (connectorId > 0) {
      const connector = context.chargePoint.getConnector(connectorId);
      if (!connector) {
        context.logger.warn(`Connector ${connectorId} not found`, LogType.OCPP);
        return { status: "Rejected" };
      }
      txProfile = connector.getActiveChargingProfile();
      transactionStart = compositeTransactionStart([connector]);
      chargerMaxW = connector.maxDeliveryPowerW;
    }
    const chargePointMaxProfile =
      context.chargePoint.getActiveChargePointMaxProfile();

    const anchor = stationNow(context.chargePoint);
    const slices = buildCompositeWattsSchedule(
      { txProfile, chargePointMaxProfile, transactionStart },
      anchor,
      duration,
    );

    const responseUnit: "W" | "A" =
      (chargingRateUnit as "W" | "A" | undefined) ?? "W";
    const limited = slices.filter((s) => Number.isFinite(s.watts));
    if (limited.length === 0) {
      if (chargerMaxW === undefined) return { status: "Rejected" };
      limited.push({ startPeriod: 0, watts: chargerMaxW });
    }
    const chargingSchedulePeriod = limited.map((s) => ({
      startPeriod: s.startPeriod,
      ...compositeLimitInUnit(s, responseUnit as ChargingRateUnitType),
    }));

    return {
      status: "Accepted",
      connectorId,
      scheduleStart: anchor.toISOString(),
      chargingSchedule: {
        duration,
        chargingRateUnit: responseUnit,
        chargingSchedulePeriod,
      },
    };
  }
}
