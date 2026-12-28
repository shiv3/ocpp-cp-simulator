import { isNonEmpty } from "@open-ocpp-stack/ocpp-ts/model";
import { stationNow } from "../stationNow";
import { resumeAfterEvseSuspension } from "../../../domain/charge-point/resumeAfterEvseSuspension";
import { isCharging } from "../../../domain/connector/energyFlow";
import type {
  ClearChargingProfileRequest as ClearChargingProfileRequestV201,
  ClearChargingProfileResponse as ClearChargingProfileResponseV201,
  GetChargingProfilesRequest as GetChargingProfilesRequestV201,
  GetChargingProfilesResponse as GetChargingProfilesResponseV201,
  GetCompositeScheduleRequest as GetCompositeScheduleRequestV201,
  GetCompositeScheduleResponse as GetCompositeScheduleResponseV201,
  ReportChargingProfilesRequest as ReportChargingProfilesRequestV201,
  SetChargingProfileRequest as SetChargingProfileRequestV201,
  SetChargingProfileResponse as SetChargingProfileResponseV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargingProfileType as ReportChargingProfileType } from "@open-ocpp-stack/ocpp-ts/model/v201";
import type {
  ActiveChargingProfile,
  Connector,
} from "../../../domain/connector/Connector";
import {
  connectorsOfEvse,
  oneOfEachEvse,
  speakerOf,
} from "../../../domain/topology/evseConnectors";
import {
  buildCompositeWattsSchedule,
  compositeTransactionStart,
  compositeLimitInUnit,
} from "../../../domain/connector/ChargingScheduleResolver";
import {
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  OCPPStatus,
} from "../../../domain/types/OcppTypes";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "./inboundRegistryV201";
import {
  profileRejection,
  purposeToDomain,
  v201ProfileToDomain,
  type IncomingChargingProfile,
} from "../../../domain/connector/v2ChargingProfile";
import { profileRefusal } from "../../../domain/charge-point/smartChargingPolicy";
import { externalConstraintProfilesV201 } from "./externalLimitsV201";
import { wireKindOf, wirePeriodOf } from "../v21/v2xProfileWire";

const REPORT_SOURCE = "CSO";
type ClearCriteria = NonNullable<
  ClearChargingProfileRequestV201["chargingProfileCriteria"]
>;
type GetCriteria = GetChargingProfilesRequestV201["chargingProfile"];

function purposeToV201(
  purpose: ChargingProfilePurposeType,
): ReportChargingProfileType["chargingProfilePurpose"] {
  switch (purpose) {
    case ChargingProfilePurposeType.ChargePointMaxProfile:
      return "ChargingStationMaxProfile";
    case ChargingProfilePurposeType.TxDefaultProfile:
      return "TxDefaultProfile";
    case ChargingProfilePurposeType.TxProfile:
      return "TxProfile";
  }
}

function domainProfileToV201(
  profile: ActiveChargingProfile,
): ReportChargingProfileType {
  return {
    id: profile.chargingProfileId,
    stackLevel: profile.stackLevel,
    chargingProfilePurpose: purposeToV201(profile.chargingProfilePurpose),
    // A 2.1 Dynamic profile and V2X periods report as the CSMS sent them
    // (#1159); every other profile is unchanged by the two wire helpers.
    ...wireKindOf(profile),
    ...(profile.recurrencyKind && { recurrencyKind: profile.recurrencyKind }),
    ...(profile.validFrom && { validFrom: profile.validFrom }),
    ...(profile.validTo && { validTo: profile.validTo }),
    chargingSchedule: [
      {
        id: profile.chargingProfileId,
        ...(profile.startSchedule &&
          !profile.dynamic && { startSchedule: profile.startSchedule }),
        ...(profile.duration !== undefined && { duration: profile.duration }),
        chargingRateUnit: profile.chargingRateUnit,
        // A stored profile has the periods its SetChargingProfile carried,
        // one at least, and wirePeriodOf gives them as the CSMS sent them.
        chargingSchedulePeriod: profile.chargingSchedulePeriods.map(
          wirePeriodOf,
        ) as unknown as ReportChargingProfileType["chargingSchedule"][number]["chargingSchedulePeriod"],
      },
    ],
  };
}

/**
 * The connectors of EVSE `evseId` (> 0) that the station still has, through
 * the station topology (#628). The 2.x profiles name an EVSE (K01); the
 * domain keeps them on connectors.
 */
const evseConnectors = (ctx: V201InboundContext, evseId: number) =>
  connectorsOfEvse(ctx.chargePoint, evseId);

/**
 * The domain connector through which the profiles of EVSE `evseId` are read and
 * changed: the station (0) for EVSE 0, else the connector in use, or the first
 * (the connectors of an EVSE share its profiles, #628). An EVSE the topology
 * does not know keeps its id, so the domain refuses it as an unknown connector.
 */
function profileHolderId(ctx: V201InboundContext, evseId: number): number {
  if (evseId === 0) return 0;
  return speakerOf(evseConnectors(ctx, evseId))?.id ?? evseId;
}

/** The 2.x evseId of the profiles held by domain connector `connectorId`. */
function evseIdOfHolder(ctx: V201InboundContext, connectorId: number): number {
  if (connectorId === 0) return 0;
  return ctx.chargePoint.topology.evseOf(connectorId) ?? connectorId;
}

function affectedConnectors(
  ctx: V201InboundContext,
  evseId: number | undefined,
): Connector[] {
  if (evseId === undefined || evseId === 0) {
    return [...ctx.chargePoint.connectors.values()];
  }
  return evseConnectors(ctx, evseId);
}

export function applyProfileStatusV201(
  ctx: V201InboundContext,
  evseId: number | undefined,
): void {
  for (const connector of affectedConnectors(ctx, evseId)) {
    if (!connector.transaction) continue;
    const watts = connector.currentScheduleLimitWatts();
    // A V2X period that discharges has an import cap of zero and is not a
    // pause (#1159); 0 for every classic period.
    const flowing =
      watts > 0 || connector.operatingPoint().dischargeRequestW > 0;
    if (!flowing && isCharging(connector)) {
      ctx.chargePoint.updateConnectorStatus(
        connector.id,
        OCPPStatus.SuspendedEVSE,
      );
    } else if (
      flowing &&
      connector.status === OCPPStatus.SuspendedEVSE &&
      !connector.energyHeld
    ) {
      resumeAfterEvseSuspension(ctx.chargePoint, connector);
    }
  }
}

function isCoherentProfileTarget(
  profile: ActiveChargingProfile,
  evseId: number,
): boolean {
  if (
    profile.chargingProfilePurpose === ChargingProfilePurposeType.TxProfile &&
    evseId === 0
  ) {
    return false;
  }
  if (
    profile.chargingProfilePurpose ===
      ChargingProfilePurposeType.ChargePointMaxProfile &&
    evseId !== 0
  ) {
    return false;
  }
  return true;
}

function rejected(reasonCode?: string): SetChargingProfileResponseV201 {
  return reasonCode === undefined
    ? { status: "Rejected" }
    : { status: "Rejected", statusInfo: { reasonCode } };
}

/**
 * K01.FR.09 / K01.FR.33: a TxProfile needs a transaction running on its EVSE,
 * and a `transactionId` it names has to be that transaction. Returns the
 * reason code to reject with, or null when the profile may be installed.
 * A TxProfile without `transactionId` binds to the running transaction (the
 * CSMS SHALL send one, K01.FR.03; the station does not turn the omission
 * into a rejection).
 */
function txProfileRejection(
  ctx: V201InboundContext,
  evseId: number,
  transactionId: string | undefined,
): string | null {
  // A closed transaction can stay attached: only a running one counts.
  const connector = evseConnectors(ctx, evseId).find(
    (c) => c.hasRunningTransaction,
  );
  const transaction = connector?.transaction ?? null;
  if (!transaction) return "TxNotFound";
  if (
    transactionId !== undefined &&
    transactionId !== String(transaction.cpTransactionId ?? transaction.id)
  ) {
    return "TxNotFound";
  }
  return null;
}

/**
 * K01.FR.52 / K01.FR.53: a TxDefaultProfile on EVSE 0 may not share its
 * `stackLevel` with a different-id TxDefaultProfile on a specific EVSE, nor
 * the reverse. The same id is a replacement (K01.FR.05), not a duplicate.
 */
function duplicatesTxDefaultAcrossScopes(
  ctx: V201InboundContext,
  profile: ActiveChargingProfile,
  evseId: number,
): boolean {
  const clashes = (other: ActiveChargingProfile) =>
    other.chargingProfilePurpose ===
      ChargingProfilePurposeType.TxDefaultProfile &&
    other.stackLevel === profile.stackLevel &&
    other.chargingProfileId !== profile.chargingProfileId;
  if (evseId === 0) {
    return [...ctx.chargePoint.connectors.values()].some((c) =>
      c.chargingProfiles.some(clashes),
    );
  }
  return ctx.chargePoint.stationProfiles.all().some(clashes);
}

export function handleSetChargingProfileV201(
  payload: unknown,
  ctx: V201InboundContext,
  /** Adds what the classic conversion does not carry to the profile about to
   *  be installed (the 2.1 V2X terms, #1159). */
  decorate?: (domain: ActiveChargingProfile) => void,
): V201HandlerResult {
  const req = payload as SetChargingProfileRequestV201;
  const incoming = req.chargingProfile as unknown as IncomingChargingProfile;
  // K01.FR.28: an EVSE the station does not have, `UnknownEVSE` recommended.
  if (
    req.evseId > 0 &&
    ctx.chargePoint.topology.connectorsOf(req.evseId).length === 0
  ) {
    return { response: rejected("UnknownEVSE") };
  }
  const rejection = profileRejection(incoming);
  if (rejection) return { response: rejected(rejection) };
  const domain = v201ProfileToDomain(
    incoming,
    profileHolderId(ctx, req.evseId),
  );
  if (!domain || !isCoherentProfileTarget(domain, req.evseId)) {
    return { response: rejected() };
  }
  decorate?.(domain);
  const refusal = profileRefusal(
    ctx.chargePoint.stationProfiles.policy,
    domain,
  );
  if (refusal) return { response: rejected(refusal.code) };

  if (domain.chargingProfilePurpose === ChargingProfilePurposeType.TxProfile) {
    const reasonCode = txProfileRejection(
      ctx,
      req.evseId,
      incoming.transactionId,
    );
    if (reasonCode) return { response: rejected(reasonCode) };
  } else if (
    domain.chargingProfilePurpose ===
      ChargingProfilePurposeType.TxDefaultProfile &&
    duplicatesTxDefaultAcrossScopes(ctx, domain, req.evseId)
  ) {
    return { response: rejected("DuplicateProfile") };
  }

  if (!ctx.chargePoint.applyChargingProfile(domain, "SetChargingProfile")) {
    return { response: rejected() };
  }

  return {
    response: { status: "Accepted" } satisfies SetChargingProfileResponseV201,
    afterResult: () => applyProfileStatusV201(ctx, req.evseId),
  };
}

function mapClearPurpose(
  criteria: ClearCriteria | undefined,
): ChargingProfilePurposeType | null | undefined {
  const purpose = criteria?.chargingProfilePurpose;
  if (purpose === undefined) return undefined;
  return purposeToDomain(purpose);
}

export function handleClearChargingProfileV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as ClearChargingProfileRequestV201;
  const criteria = req.chargingProfileCriteria;
  const purpose = mapClearPurpose(criteria);
  if (purpose === null) {
    return {
      response: {
        status: "Unknown",
      } satisfies ClearChargingProfileResponseV201,
    };
  }

  const removeCriteria = {
    profileId: req.chargingProfileId,
    purpose,
    stackLevel: criteria?.stackLevel,
  };
  const evseId = criteria?.evseId;
  const cleared = ctx.chargePoint.clearChargingProfiles(
    evseId === undefined ? undefined : profileHolderId(ctx, evseId),
    removeCriteria,
    "ClearChargingProfile",
  );

  if (cleared.length === 0) {
    return {
      response: {
        status: "Unknown",
      } satisfies ClearChargingProfileResponseV201,
    };
  }

  return {
    response: {
      status: "Accepted",
    } satisfies ClearChargingProfileResponseV201,
    afterResult: () => applyProfileStatusV201(ctx, evseId),
  };
}

function matchesGetCriteria(
  profile: ActiveChargingProfile,
  criteria: GetCriteria,
): boolean {
  if (criteria.chargingProfilePurpose !== undefined) {
    const purpose = purposeToDomain(criteria.chargingProfilePurpose);
    if (!purpose || profile.chargingProfilePurpose !== purpose) return false;
  }
  if (
    criteria.stackLevel !== undefined &&
    profile.stackLevel !== criteria.stackLevel
  ) {
    return false;
  }
  if (
    criteria.chargingProfileId !== undefined &&
    !criteria.chargingProfileId.includes(profile.chargingProfileId)
  ) {
    return false;
  }
  return true;
}

function getCandidateProfiles(
  ctx: V201InboundContext,
  evseId: number | undefined,
): ActiveChargingProfile[] {
  // K09.FR.04-06: an EVSE n > 0 reports the profiles installed on that EVSE,
  // EVSE 0 only the station-level ones, no evseId all of them.
  const profiles: ActiveChargingProfile[] = [];
  if (evseId === undefined || evseId === 0) {
    profiles.push(...ctx.chargePoint.stationProfiles.all());
  }
  if (evseId === undefined) {
    for (const connector of oneOfEachEvse(ctx.chargePoint)) {
      profiles.push(...connector.chargingProfiles);
    }
  } else if (evseId > 0) {
    const holder = ctx.chargePoint.getConnector(profileHolderId(ctx, evseId));
    if (holder) profiles.push(...holder.chargingProfiles);
  }
  return profiles;
}

/** The profiles grouped by the 2.x EVSE they are installed on. */
function groupByEvseId(
  ctx: V201InboundContext,
  profiles: ActiveChargingProfile[],
): Map<number, ActiveChargingProfile[]> {
  const groups = new Map<number, ActiveChargingProfile[]>();
  for (const profile of profiles) {
    const evseId = evseIdOfHolder(ctx, profile.connectorId);
    const group = groups.get(evseId);
    if (group) {
      group.push(profile);
    } else {
      groups.set(evseId, [profile]);
    }
  }
  return groups;
}

/** The external-constraint profiles (#931, K11.FR.06, K12.FR.05) a
 *  GetChargingProfiles selects: they sit on an EVSE (never EVSE 0), at stack
 *  level 0, with the source of their external system. */
function externalMatches(
  ctx: V201InboundContext,
  evseId: number | undefined,
  criteria: GetCriteria,
) {
  return externalConstraintProfilesV201(ctx.chargePoint).filter(
    (e) =>
      (evseId === undefined || evseId === e.evseId) &&
      (criteria.chargingProfilePurpose === undefined ||
        criteria.chargingProfilePurpose ===
          "ChargingStationExternalConstraints") &&
      (criteria.stackLevel === undefined || criteria.stackLevel === 0) &&
      (criteria.chargingProfileId === undefined ||
        criteria.chargingProfileId.includes(e.profile.id)) &&
      (criteria.chargingLimitSource === undefined ||
        criteria.chargingLimitSource.includes(e.limitSource)),
  );
}

type Report = Omit<ReportChargingProfilesRequestV201, "requestId">;

export function handleGetChargingProfilesV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as GetChargingProfilesRequestV201;
  const criteria = req.chargingProfile;
  const external = externalMatches(ctx, req.evseId, criteria);
  const matches =
    criteria.chargingLimitSource !== undefined &&
    !criteria.chargingLimitSource.includes(REPORT_SOURCE)
      ? []
      : getCandidateProfiles(ctx, req.evseId).filter((profile) =>
          matchesGetCriteria(profile, criteria),
        );
  if (matches.length === 0 && external.length === 0) {
    return {
      response: {
        status: "NoProfiles",
      } satisfies GetChargingProfilesResponseV201,
    };
  }

  return {
    response: {
      status: "Accepted",
    } satisfies GetChargingProfilesResponseV201,
    afterResult: () => {
      // One report per EVSE and source (the CSMS's own profiles are CSO, an
      // external limit has the source of its system); K09.FR.02: every
      // report but the last says more follow, so the CSMS can tell when the
      // answer is complete.
      const reports: Report[] = [...groupByEvseId(ctx, matches)].map(
        ([evseId, profiles]): Report => ({
          chargingLimitSource: REPORT_SOURCE,
          evseId,
          chargingProfile: profiles.map(domainProfileToV201) as [
            ReportChargingProfileType,
            ...ReportChargingProfileType[],
          ],
        }),
      );
      for (const e of external) {
        reports.push({
          chargingLimitSource: e.limitSource,
          evseId: e.evseId,
          chargingProfile: [e.profile],
        });
      }
      reports.forEach(({ chargingLimitSource, evseId, chargingProfile }, i) => {
        ctx.sendCall("ReportChargingProfiles", {
          requestId: req.requestId,
          chargingLimitSource,
          ...(i < reports.length - 1 && { tbc: true }),
          evseId,
          chargingProfile,
        } satisfies ReportChargingProfilesRequestV201);
      });
    },
  };
}

export function handleGetCompositeScheduleV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as GetCompositeScheduleRequestV201;
  const anchor = stationNow(ctx.chargePoint);
  let txProfile: ActiveChargingProfile | null = null;
  let transactionStart = compositeTransactionStart(
    ctx.chargePoint.connectors.values(),
    true,
  );

  if (req.evseId > 0) {
    const connector = ctx.chargePoint.getConnector(
      profileHolderId(ctx, req.evseId),
    );
    if (!connector) {
      return {
        response: {
          status: "Rejected",
        } satisfies GetCompositeScheduleResponseV201,
      };
    }
    txProfile = connector.getActiveChargingProfile(anchor);
    // The connector in use of the EVSE: its transaction's start.
    transactionStart = compositeTransactionStart([connector]);
  }

  const chargePointMaxProfile =
    ctx.chargePoint.getActiveChargePointMaxProfile(anchor);
  const unit = (req.chargingRateUnit ?? ChargingRateUnitType.W) as
    ChargingRateUnitType.W | ChargingRateUnitType.A;
  const finitePeriods = buildCompositeWattsSchedule(
    { txProfile, chargePointMaxProfile, transactionStart },
    anchor,
    req.duration,
  )
    .filter((period) => Number.isFinite(period.watts))
    // Restated in the winning profile's own unit, with the joint phase
    // count as `numberPhases`, the same rule as 1.6 (#323).
    .map((period) => ({
      startPeriod: period.startPeriod,
      ...compositeLimitInUnit(period, unit),
    }));

  if (!isNonEmpty(finitePeriods)) {
    return {
      response: {
        status: "Accepted",
      } satisfies GetCompositeScheduleResponseV201,
    };
  }

  return {
    response: {
      status: "Accepted",
      schedule: {
        evseId: req.evseId,
        duration: req.duration,
        scheduleStart: anchor.toISOString(),
        chargingRateUnit: unit,
        chargingSchedulePeriod: finitePeriods,
      },
    } satisfies GetCompositeScheduleResponseV201,
  };
}
