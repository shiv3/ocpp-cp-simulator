// OCPP 2.1 SetChargingProfile: the options 2.1 adds to a charging profile that
// this station does not implement. The 2.0.1 schema forbids every one of these
// fields, so the checks only ever see 2.1 traffic.
import type {
  V201HandlerResult,
  V201InboundContext,
} from "../v201/inboundRegistryV201";
import { handleSetChargingProfileV201 } from "../v201/smartChargingV201";

type Period = Record<string, unknown> & { operationMode?: unknown };
type Schedule = Record<string, unknown> & {
  chargingSchedulePeriod?: Period[];
};
type Profile = Record<string, unknown> & {
  chargingProfilePurpose?: unknown;
  chargingSchedule?: Schedule[];
};

/** The default operation mode (2.1 K01.FR.110 note: absent means ChargingOnly). */
const DEFAULT_OPERATION_MODE = "ChargingOnly";

/** 2.1 purposes that need SmartChargingCtrlr.SupportedAdditionalPurposes. */
const ADDITIONAL_PURPOSES = new Set(["PriorityCharging", "LocalGeneration"]);

/**
 * The reason code a 2.1 SetChargingProfile is Rejected with because it uses an
 * option the station does not support, or null. The station reports none of
 * SmartChargingCtrlr.SupportedAdditionalPurposes, V2XChargingCtrlr
 * .SupportedOperationModes and SupportsFeature[UseLocalTime | RandomizedDelay |
 * LimitAtSoC | DynamicProfiles | EvseSleep], so each option is "not supported".
 */
export function unsupportedProfileOptionV21(profile: Profile): string | null {
  // K01.FR.120: optional reasonCode "UnsupportedPurpose".
  if (ADDITIONAL_PURPOSES.has(String(profile.chargingProfilePurpose))) {
    return "UnsupportedPurpose";
  }
  const schedules = Array.isArray(profile.chargingSchedule)
    ? profile.chargingSchedule
    : [];
  const periods = schedules.flatMap((schedule) =>
    Array.isArray(schedule.chargingSchedulePeriod)
      ? schedule.chargingSchedulePeriod
      : [],
  );
  // K01.FR.114 / K01.FR.115: a mode other than ChargingOnly that the station
  // does not list in V2XSupportedOperationModes; reasonCode is required.
  if (
    periods.some(
      (period) =>
        period.operationMode !== undefined &&
        period.operationMode !== DEFAULT_OPERATION_MODE,
    )
  ) {
    return "InvalidOperationMode";
  }
  // K01.FR.122: dynUpdateInterval / dynUpdateTime need kind Dynamic, which the
  // station does not support either (SupportsFeature[DynamicProfiles] absent).
  if (
    profile.dynUpdateInterval !== undefined ||
    profile.dynUpdateTime !== undefined
  ) {
    return "InvalidProfile";
  }
  for (const schedule of schedules) {
    // K01.FR.123 (useLocalTime = true), K01.FR.124 (randomizedDelay > 0),
    // K01.FR.125 (limitAtSoC present): optional reasonCode "InvalidSchedule".
    if (schedule.useLocalTime === true) return "InvalidSchedule";
    if (
      typeof schedule.randomizedDelay === "number" &&
      schedule.randomizedDelay > 0
    ) {
      return "InvalidSchedule";
    }
    if (schedule.limitAtSoC !== undefined) return "InvalidSchedule";
  }
  // K01.FR.126: evseSleep only during operationMode Idle, which is rejected
  // above, so any evseSleep = true here is invalid.
  if (periods.some((period) => period.evseSleep === true)) {
    return "InvalidSchedule";
  }
  return null;
}

/** Drops `operationMode: "ChargingOnly"`: it is the default, so the period
 *  means the same without it and the 2.0.1 conversion can represent it (the
 *  station keeps no operation mode, as it keeps no `phaseToUse`). */
function withoutDefaultOperationMode(profile: Profile): Profile {
  if (!Array.isArray(profile.chargingSchedule)) return profile;
  return {
    ...profile,
    chargingSchedule: profile.chargingSchedule.map((schedule) =>
      Array.isArray(schedule.chargingSchedulePeriod)
        ? {
            ...schedule,
            // Only ChargingOnly gets here: any other mode was Rejected.
            chargingSchedulePeriod: schedule.chargingSchedulePeriod.map(
              ({ operationMode: _default, ...period }) => period,
            ),
          }
        : schedule,
    ),
  };
}

export function handleSetChargingProfileV21(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as { chargingProfile: Profile } & Record<string, unknown>;
  const reasonCode = unsupportedProfileOptionV21(req.chargingProfile);
  if (reasonCode !== null) {
    return { response: { status: "Rejected", statusInfo: { reasonCode } } };
  }
  return handleSetChargingProfileV201(
    {
      ...req,
      chargingProfile: withoutDefaultOperationMode(req.chargingProfile),
    },
    ctx,
  );
}
