import { stationNow } from "../stationNow";
import { resumeAfterEvseSuspension } from "../../../domain/charge-point/resumeAfterEvseSuspension";
import type {
  ClearChargingProfileRequestV201,
  ClearChargingProfileResponseV201,
  GetChargingProfilesRequestV201,
  GetChargingProfilesResponseV201,
  GetCompositeScheduleRequestV201,
  GetCompositeScheduleResponseV201,
  SetChargingProfileRequestV201,
  SetChargingProfileResponseV201,
} from "@ocpp-cp-simulator/ocpp/index";
import type {
  ChargingProfileType as ReportChargingProfileType,
  ReportChargingProfilesRequestV201,
} from "@ocpp-cp-simulator/ocpp/v201/types/report-charging-profiles-request";
import type {
  ActiveChargingProfile,
  Connector,
} from "../../../domain/connector/Connector";
import {
  buildCompositeWattsSchedule,
  compositeLimitInUnit,
} from "../../../domain/connector/ChargingScheduleResolver";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  OCPPStatus,
  RecurrencyKindType,
} from "../../../domain/types/OcppTypes";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "./inboundRegistryV201";

const REPORT_SOURCE = "CSO";
const REPRESENTABLE_PERIOD_KEYS = new Set([
  "startPeriod",
  "limit",
  "numberPhases",
  "phaseToUse",
  "customData",
]);

type IncomingChargingProfile = {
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

type ClearCriteria = NonNullable<
  ClearChargingProfileRequestV201["chargingProfileCriteria"]
>;
type GetCriteria = GetChargingProfilesRequestV201["chargingProfile"];

function purposeToDomain(purpose: string): ChargingProfilePurposeType | null {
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

function v201ProfileToDomain(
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

function domainProfileToV201(
  profile: ActiveChargingProfile,
): ReportChargingProfileType {
  return {
    id: profile.chargingProfileId,
    stackLevel: profile.stackLevel,
    chargingProfilePurpose: purposeToV201(profile.chargingProfilePurpose),
    chargingProfileKind: profile.chargingProfileKind,
    ...(profile.recurrencyKind && { recurrencyKind: profile.recurrencyKind }),
    ...(profile.validFrom && { validFrom: profile.validFrom }),
    ...(profile.validTo && { validTo: profile.validTo }),
    chargingSchedule: [
      {
        id: profile.chargingProfileId,
        ...(profile.startSchedule && { startSchedule: profile.startSchedule }),
        ...(profile.duration !== undefined && { duration: profile.duration }),
        chargingRateUnit: profile.chargingRateUnit,
        chargingSchedulePeriod:
          profile.chargingSchedulePeriods as ReportChargingProfileType["chargingSchedule"][number]["chargingSchedulePeriod"],
      },
    ],
  };
}

/**
 * The connectors of EVSE `evseId` (> 0) that the station still has, through
 * the station topology (#628). The 2.x profiles name an EVSE (K01); the
 * domain keeps them on connectors.
 */
function evseConnectors(ctx: V201InboundContext, evseId: number): Connector[] {
  const connectors: Connector[] = [];
  for (const id of ctx.chargePoint.topology.connectorsOf(evseId)) {
    const connector = ctx.chargePoint.getConnector(id);
    if (connector) connectors.push(connector);
  }
  return connectors;
}

/**
 * The domain connector that holds the profiles of EVSE `evseId`: the
 * station (0) for EVSE 0, else the EVSE's first connector, which on the 1:1
 * station is its only one. An EVSE the topology does not know keeps its id,
 * so the domain refuses it as an unknown connector as before. EVSE-level
 * profile sets come with multi-connector EVSEs (#628).
 */
function profileHolderId(ctx: V201InboundContext, evseId: number): number {
  if (evseId === 0) return 0;
  return ctx.chargePoint.topology.connectorsOf(evseId)[0] ?? evseId;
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

function applyProfileStatusV201(
  ctx: V201InboundContext,
  evseId: number | undefined,
): void {
  for (const connector of affectedConnectors(ctx, evseId)) {
    if (!connector.transaction) continue;
    const watts = connector.currentScheduleLimitWatts();
    if (watts === 0 && connector.status === OCPPStatus.Charging) {
      ctx.chargePoint.updateConnectorStatus(
        connector.id,
        OCPPStatus.SuspendedEVSE,
      );
    } else if (
      watts > 0 &&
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
function profileRejection(incoming: IncomingChargingProfile): string | null {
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

export function handleSetChargingProfileV201(
  payload: unknown,
  ctx: V201InboundContext,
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
    for (const connector of ctx.chargePoint.connectors.values()) {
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

export function handleGetChargingProfilesV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as GetChargingProfilesRequestV201;
  const criteria = req.chargingProfile;
  if (
    criteria.chargingLimitSource !== undefined &&
    !criteria.chargingLimitSource.includes(REPORT_SOURCE)
  ) {
    return {
      response: {
        status: "NoProfiles",
      } satisfies GetChargingProfilesResponseV201,
    };
  }

  const matches = getCandidateProfiles(ctx, req.evseId).filter((profile) =>
    matchesGetCriteria(profile, criteria),
  );
  if (matches.length === 0) {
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
      // One report per EVSE; K09.FR.02: every report but the last says more
      // follow, so the CSMS can tell when the answer is complete.
      const groups = [...groupByEvseId(ctx, matches)];
      groups.forEach(([evseId, profiles], index) => {
        const chargingProfile = profiles.map(domainProfileToV201) as [
          ReportChargingProfileType,
          ...ReportChargingProfileType[],
        ];
        ctx.sendCall("ReportChargingProfiles", {
          requestId: req.requestId,
          chargingLimitSource: REPORT_SOURCE,
          ...(index < groups.length - 1 && { tbc: true }),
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
  }

  const chargePointMaxProfile =
    ctx.chargePoint.getActiveChargePointMaxProfile(anchor);
  const unit = (req.chargingRateUnit ?? ChargingRateUnitType.W) as
    ChargingRateUnitType.W | ChargingRateUnitType.A;
  const finitePeriods = buildCompositeWattsSchedule(
    { txProfile, chargePointMaxProfile },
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

  if (finitePeriods.length === 0) {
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
        chargingSchedulePeriod: finitePeriods as NonNullable<
          GetCompositeScheduleResponseV201["schedule"]
        >["chargingSchedulePeriod"],
      },
    } satisfies GetCompositeScheduleResponseV201,
  };
}
