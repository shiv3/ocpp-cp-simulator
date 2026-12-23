import type {
  ActiveChargingProfile,
  ChargingSchedulePeriod,
} from "../../../domain/connector/ConnectorEvents";

/**
 * How a stored profile goes back on the wire where the 2.1 V2X model differs
 * from the classic one (#1159). Both helpers return a classic profile's own
 * values, so its report is unchanged.
 */

/** The schedule period as the CSMS sent it: a V2X period reports its own
 *  `limit` (or none), not the import cap derived from its setpoint. */
export function wirePeriodOf(period: ChargingSchedulePeriod): unknown {
  const term = period.v2x;
  if (!term) return period;
  return {
    startPeriod: period.startPeriod,
    ...(term.limit !== undefined && { limit: term.limit }),
    ...(period.numberPhases !== undefined && {
      numberPhases: period.numberPhases,
    }),
    ...(term.dischargeLimit !== undefined && {
      dischargeLimit: term.dischargeLimit,
    }),
    ...(term.setpoint !== undefined && { setpoint: term.setpoint }),
    operationMode: term.operationMode,
  };
}

/** `chargingProfileKind`, and for a Dynamic profile the time of its last
 *  update (K28.FR.05, K28.FR.09) and its update interval. */
export function wireKindOf<Kind extends string>(
  profile: ActiveChargingProfile & { chargingProfileKind: Kind },
): {
  chargingProfileKind: Kind;
  dynUpdateInterval?: number;
  dynUpdateTime?: string;
} {
  if (!profile.dynamic) {
    return { chargingProfileKind: profile.chargingProfileKind };
  }
  return {
    chargingProfileKind: "Dynamic" as Kind,
    ...(profile.dynamic.updateInterval !== undefined && {
      dynUpdateInterval: profile.dynamic.updateInterval,
    }),
    dynUpdateTime: profile.dynamic.updateTime,
  };
}
