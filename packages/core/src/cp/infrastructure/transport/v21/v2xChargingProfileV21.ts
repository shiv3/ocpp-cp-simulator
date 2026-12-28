import type {
  SetChargingProfileRequest as SetChargingProfileRequestV21,
  SetChargingProfileResponse as SetChargingProfileResponseV21,
  UpdateDynamicScheduleRequest as UpdateDynamicScheduleRequestV21,
  UpdateDynamicScheduleResponse as UpdateDynamicScheduleResponseV21,
} from "@open-ocpp-stack/ocpp-ts/model/v21";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import type { ActiveChargingProfile } from "../../../domain/connector/ConnectorEvents";
import {
  importLimitOf,
  SUPPORTED_OPERATION_MODES,
  vehicleBidirectionalOf,
  type V2xOperationMode,
  type V2xPeriodTerm,
} from "../../../domain/v2x/V2xSchedule";
import { stationNow } from "../stationNow";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "../v201/inboundRegistryV201";
import {
  applyProfileStatusV201,
  handleSetChargingProfileV201,
} from "../v201/smartChargingV201";
import { handleSetChargingProfileV21 as handleSetChargingProfileMainV21 } from "./setChargingProfileV21";
import { bidirectionalOf, isBidirectionalStation } from "./v2xStationState";

/**
 * SetChargingProfile and UpdateDynamicSchedule for the 2.1 V2X periods
 * (block Q, #1159) on a station with a bidirectional connector. A profile
 * without any 2.1 field, and every profile on a station without such a
 * connector, takes the 2.0.1 path unchanged.
 */

type Period = Record<string, unknown> & { startPeriod: number };
type Schedule = Record<string, unknown> & {
  chargingSchedulePeriod?: Period[];
};
type Profile = Record<string, unknown> & {
  chargingProfilePurpose: string;
  chargingProfileKind: string;
  chargingSchedule?: Schedule[];
};

/** The period fields the V2X path understands. */
const PERIOD_KEYS = new Set([
  "startPeriod",
  "limit",
  "numberPhases",
  "phaseToUse",
  "dischargeLimit",
  "setpoint",
  "operationMode",
  "evseSleep",
  "customData",
]);
/** Fields that make a period a V2X one. */
const V2X_KEYS = ["operationMode", "setpoint", "dischargeLimit"] as const;
const PER_PHASE = /_L[23]$/;
/** The modes that need a vehicle able to discharge (K01.FR.116). */
const BIDIRECTIONAL_MODES: ReadonlySet<string> = new Set([
  "CentralSetpoint",
  "CentralFrequency",
  "LocalFrequency",
  "LocalLoadBalancing",
  "Idle",
]);

function rejected(
  reasonCode: string,
  additionalInfo?: string,
): V201HandlerResult {
  return {
    response: {
      status: "Rejected",
      statusInfo: {
        reasonCode,
        ...(additionalInfo !== undefined && { additionalInfo }),
      },
    } satisfies SetChargingProfileResponseV21,
  };
}

/** Whether the profile uses anything of 2.1 this module is about. */
function usesV2x(profile: Profile): boolean {
  if (profile.chargingProfileKind === "Dynamic") return true;
  if ("dynUpdateInterval" in profile || "dynUpdateTime" in profile) return true;
  return (profile.chargingSchedule ?? []).some((schedule) =>
    (schedule.chargingSchedulePeriod ?? []).some((period) =>
      Object.keys(period).some((key) => !isClassicPeriodKey(key)),
    ),
  );
}

function isClassicPeriodKey(key: string): boolean {
  return (
    key === "startPeriod" ||
    key === "limit" ||
    key === "numberPhases" ||
    key === "phaseToUse" ||
    key === "customData"
  );
}

function connectorsOfEvse(
  chargePoint: ChargePoint,
  evseId: number,
): Connector[] {
  if (evseId === 0) return [...chargePoint.connectors.values()];
  const connectors: Connector[] = [];
  for (const id of chargePoint.topology.connectorsOf(evseId)) {
    const connector = chargePoint.getConnector(id);
    if (connector) connectors.push(connector);
  }
  return connectors;
}

/** The V2X term of a wire period, `null` for a classic period. */
function termOf(period: Period): V2xPeriodTerm | null {
  if (!V2X_KEYS.some((key) => key in period)) return null;
  return {
    operationMode: (period.operationMode ?? "ChargingOnly") as V2xOperationMode,
    ...(typeof period.limit === "number" && { limit: period.limit }),
    ...(typeof period.setpoint === "number" && { setpoint: period.setpoint }),
    ...(typeof period.dischargeLimit === "number" && {
      dischargeLimit: period.dischargeLimit,
    }),
  };
}

/** Why a period cannot be installed (the reasonCode), or `null`. */
function periodProblem(period: Period): string | null {
  const keys = Object.keys(period);
  // V2X.10 / K01.FR.144: the simulated vehicle reports no per-phase powers.
  if (keys.some((key) => PER_PHASE.test(key))) return "PhaseConflict";
  const mode = (period.operationMode ?? "ChargingOnly") as string;
  // Q09.FR.01
  if (mode === "LocalLoadBalancing") return "UnsupportedParam";
  // K01.FR.115
  if (!(SUPPORTED_OPERATION_MODES as readonly string[]).includes(mode)) {
    return "InvalidOperationMode";
  }
  // K01.FR.126
  if (period.evseSleep === true && mode !== "Idle") return "InvalidSchedule";
  if (mode === "Idle") {
    // Q10.FR.02
    const forbidden = [
      "limit",
      "dischargeLimit",
      "setpoint",
      "setpointReactive",
    ];
    return forbidden.some((key) => key in period) ? "InvalidSchedule" : null;
  }
  // Fields of modes the station does not run (reactive power, the frequency
  // curves, preconditioning).
  if (keys.some((key) => !PERIOD_KEYS.has(key))) return "UnsupportedParam";
  const { limit, setpoint, dischargeLimit } = period;
  if (mode === "ChargingOnly") {
    // "Limits and setpoints per operation mode": a limit, and no setpoint or
    // dischargeLimit.
    return typeof limit === "number" &&
      setpoint === undefined &&
      dischargeLimit === undefined
      ? null
      : "InvalidSchedule";
  }
  // CentralSetpoint, CentralFrequency: the setpoint is required.
  if (typeof setpoint !== "number") return "InvalidSchedule";
  // V2X.05
  if (typeof limit === "number" && setpoint > limit) return "InvalidSchedule";
  if (typeof dischargeLimit === "number" && setpoint < dischargeLimit) {
    return "InvalidSchedule";
  }
  return null;
}

/** The modes of the profile's first schedule other than ChargingOnly. */
function v2xModesOf(periods: readonly Period[]): string[] {
  return periods
    .map((period) => (period.operationMode ?? "ChargingOnly") as string)
    .filter((mode) => mode !== "ChargingOnly");
}

export function handleSetChargingProfileV21(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as SetChargingProfileRequestV21;
  const profile = req.chargingProfile as unknown as Profile;
  if (!usesV2x(profile) || !isBidirectionalStation(ctx.chargePoint)) {
    return handleSetChargingProfileMainV21(payload, ctx);
  }

  const schedule = profile.chargingSchedule?.[0];
  const periods = schedule?.chargingSchedulePeriod ?? [];
  if (!schedule || periods.length === 0) {
    return handleSetChargingProfileMainV21(payload, ctx);
  }
  const dynamic = profile.chargingProfileKind === "Dynamic";
  // K01.FR.122
  if (
    !dynamic &&
    ("dynUpdateInterval" in profile || "dynUpdateTime" in profile)
  ) {
    return rejected("InvalidProfile");
  }
  // K28.FR.01 - K28.FR.03
  if (
    dynamic &&
    (profile.chargingSchedule?.length !== 1 ||
      periods.length !== 1 ||
      periods[0].startPeriod !== 0)
  ) {
    return rejected("InvalidSchedule");
  }
  for (const period of periods) {
    const problem = periodProblem(period);
    if (problem) {
      return rejected(
        problem,
        `chargingSchedule ${String(schedule.id)}, startPeriod ${period.startPeriod}`,
      );
    }
  }

  const modes = v2xModesOf(periods);
  const txPurpose =
    profile.chargingProfilePurpose === "TxProfile" ||
    profile.chargingProfilePurpose === "TxDefaultProfile";
  // K01.FR.111 - K01.FR.114: only the Tx profiles carry the V2X modes the
  // station runs.
  if (modes.length > 0 && !txPurpose) return rejected("InvalidOperationMode");
  const targets = connectorsOfEvse(ctx.chargePoint, req.evseId);
  // K01.FR.115: SupportedOperationModes is per EVSE, and an EVSE that only
  // charges supports ChargingOnly alone.
  if (
    modes.length > 0 &&
    req.evseId !== 0 &&
    !targets.some((connector) => bidirectionalOf(connector))
  ) {
    return rejected("InvalidOperationMode");
  }
  // K01.FR.116: a TxProfile is for a running transaction, whose vehicle is
  // known; it has to be able to discharge.
  const running = targets.find((connector) => connector.hasRunningTransaction);
  if (
    profile.chargingProfilePurpose === "TxProfile" &&
    running &&
    modes.some((mode) => BIDIRECTIONAL_MODES.has(mode)) &&
    !vehicleBidirectionalOf(running.evSettings)
  ) {
    return rejected("InvalidOperationMode");
  }

  // The classic conversion installs the profile with each period's import
  // cap as its limit; the V2X terms are put back on the stored profile.
  const terms = periods.map(termOf);
  const nowIso = stationNow(ctx.chargePoint).toISOString();
  const updateTime =
    typeof profile.dynUpdateTime === "string" ? profile.dynUpdateTime : nowIso;
  const classic = {
    ...req,
    chargingProfile: {
      ...profile,
      chargingProfileKind: dynamic ? "Absolute" : profile.chargingProfileKind,
      chargingSchedule: [
        {
          ...schedule,
          ...(dynamic && { startSchedule: updateTime }),
          chargingSchedulePeriod: periods.map((period, i) => {
            const term = terms[i];
            return {
              startPeriod: period.startPeriod,
              limit: term ? importLimitOf(term) : period.limit,
              ...(period.numberPhases !== undefined && {
                numberPhases: period.numberPhases,
              }),
            };
          }),
        },
      ],
    },
  };
  return handleSetChargingProfileV201(classic, ctx, (domain) => {
    domain.chargingSchedulePeriods.forEach((period, i) => {
      const term = terms[i];
      if (term) period.v2x = term;
    });
    if (dynamic) {
      // K28.FR.05: the time of the last update, the receipt when none came
      // with the profile. The schedule counts from it, so that its duration
      // ends the profile when no update arrives (K28.FR.13).
      domain.dynamic = {
        updateTime,
        ...(typeof profile.dynUpdateInterval === "number" && {
          updateInterval: profile.dynUpdateInterval,
        }),
      };
      if (typeof schedule.duration === "number") {
        domain.duration = schedule.duration;
      }
    }
  });
}

/** The stored profile `id` and the 2.x evseId it is held for. */
function findProfile(
  chargePoint: ChargePoint,
  id: number,
): { profile: ActiveChargingProfile; evseId: number } | null {
  const station = chargePoint.stationProfiles
    .all()
    .find((p) => p.chargingProfileId === id);
  if (station) return { profile: station, evseId: 0 };
  for (const connector of chargePoint.connectors.values()) {
    const profile = connector.chargingProfiles.find(
      (p) => p.chargingProfileId === id,
    );
    if (profile) {
      return {
        profile,
        evseId: chargePoint.topology.evseOf(connector.id) ?? connector.id,
      };
    }
  }
  return null;
}

function updateRejected(reasonCode?: string): V201HandlerResult {
  return {
    response: {
      status: "Rejected",
      ...(reasonCode !== undefined && { statusInfo: { reasonCode } }),
    } satisfies UpdateDynamicScheduleResponseV21,
  };
}

export function handleUpdateDynamicScheduleV21(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  // The answer of a station without a bidirectional connector, as before.
  if (!isBidirectionalStation(ctx.chargePoint)) return updateRejected();
  const req = payload as UpdateDynamicScheduleRequestV21;
  const found = findProfile(ctx.chargePoint, req.chargingProfileId);
  if (!found) return updateRejected();
  const { profile, evseId } = found;
  // K28.FR.11
  if (!profile.dynamic) return updateRejected("InvalidProfile");

  const update = req.scheduleUpdate as Record<string, unknown>;
  const keys = Object.keys(update).filter((key) => key !== "customData");
  if (keys.some((key) => PER_PHASE.test(key))) {
    return updateRejected("PhaseConflict");
  }
  if (keys.some((key) => key.startsWith("setpointReactive"))) {
    return updateRejected("UnsupportedParam");
  }
  const period = profile.chargingSchedulePeriods[0];
  const previous: V2xPeriodTerm = period.v2x ?? {
    operationMode: "ChargingOnly",
    limit: period.limit,
  };
  const term: V2xPeriodTerm = {
    ...previous,
    ...(typeof update.limit === "number" && { limit: update.limit }),
    ...(typeof update.setpoint === "number" && { setpoint: update.setpoint }),
    ...(typeof update.dischargeLimit === "number" && {
      dischargeLimit: update.dischargeLimit,
    }),
  };
  const problem = periodProblem({ startPeriod: 0, ...term });
  if (problem) return updateRejected(problem);

  // K28.FR.06: applied at once; K28.FR.09: the update time is now, and with
  // it the schedule (and its duration, K28.FR.14) starts over.
  const nowIso = stationNow(ctx.chargePoint).toISOString();
  const updated: ActiveChargingProfile = {
    ...profile,
    startSchedule: nowIso,
    dynamic: { ...profile.dynamic, updateTime: nowIso },
    chargingSchedulePeriods: [
      {
        ...period,
        limit: importLimitOf(term),
        ...(period.v2x || keys.some((key) => key !== "limit")
          ? { v2x: term }
          : {}),
      },
    ],
  };
  if (!ctx.chargePoint.applyChargingProfile(updated, "SetChargingProfile")) {
    return updateRejected();
  }
  return {
    response: {
      status: "Accepted",
    } satisfies UpdateDynamicScheduleResponseV21,
    afterResult: () => applyProfileStatusV201(ctx, evseId),
  };
}
