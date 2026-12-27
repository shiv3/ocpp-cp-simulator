// `chargerCapabilities.smartCharging`: what a station does with the charging
// profiles a CSMS sends it, where the standard leaves it free: which stack
// levels, purposes, kinds and rate units it accepts, whether an accepted
// limit reaches the charging model, and when it forgets its profiles.
export type SmartChargingLoss =
  "boot" | "connectionLoss" | "transactionEnd" | "transactionEnd:all";

export interface SmartChargingPolicy {
  /** Stack levels the station takes (inclusive); others are refused. */
  readonly acceptStackLevels?: { readonly min?: number; readonly max?: number };
  /** `ChargingProfilePurposeType` values the station takes. */
  readonly acceptPurposes?: readonly string[];
  /** `ChargingProfileKindType` values the station takes. */
  readonly acceptKinds?: readonly string[];
  /** Rate units the station takes: `A` or `W`. */
  readonly acceptRateUnits?: readonly string[];
  /** `acceptedNotApplied`: a profile is stored and answered Accepted but the
   *  limit never reaches the vehicle. Default `applied`. */
  readonly applyLimit?: "applied" | "acceptedNotApplied";
  /** When the station forgets its profiles, silently:
   *  `boot`: every profile, when it reboots;
   *  `connectionLoss`: the station-wide profiles, when the connection is lost
   *  (1.6 3.13.6 and K06.FR.01 keep them in force while offline);
   *  `transactionEnd`: the TxProfile of the ended transaction (what a station
   *  does anyway, so it changes nothing);
   *  `transactionEnd:all`: every profile of that connector. */
  readonly profilesLostOn?: readonly SmartChargingLoss[];
}

/** Why a profile is refused, in the words of the 2.x reason codes. */
export type ProfileRefusal =
  | { readonly code: "InvalidStackLevel"; readonly message: string }
  | { readonly code: "UnsupportedPurpose"; readonly message: string }
  | { readonly code: "UnsupportedKind"; readonly message: string }
  | { readonly code: "UnsupportedRateUnit"; readonly message: string };

/** `ChargingStationMaxProfile` is the 2.x name of `ChargePointMaxProfile`. */
const PURPOSES = [
  "ChargePointMaxProfile",
  "ChargingStationMaxProfile",
  "TxDefaultProfile",
  "TxProfile",
];
const KINDS = ["Absolute", "Recurring", "Relative"];
const purposeName = (purpose: string): string =>
  purpose === "ChargingStationMaxProfile" ? "ChargePointMaxProfile" : purpose;
const UNITS = ["A", "W"];
const LOSSES = [
  "boot",
  "connectionLoss",
  "transactionEnd",
  "transactionEnd:all",
];
const KEYS = [
  "acceptStackLevels",
  "acceptPurposes",
  "acceptKinds",
  "acceptRateUnits",
  "applyLimit",
  "profilesLostOn",
];

/** Why `value` is malformed, or `null`. */
export function smartChargingProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "smartCharging must be an object";
  }
  const v = value as Record<string, unknown>;
  const stray = Object.keys(v).find((k) => !KEYS.includes(k));
  if (stray !== undefined) return `smartCharging.${stray} is not a field`;
  const levels = v.acceptStackLevels;
  if (levels !== undefined) {
    if (
      typeof levels !== "object" ||
      levels === null ||
      Array.isArray(levels)
    ) {
      return "smartCharging.acceptStackLevels must be an object";
    }
    const l = levels as Record<string, unknown>;
    const extra = Object.keys(l).find((k) => k !== "min" && k !== "max");
    if (extra !== undefined) {
      return `smartCharging.acceptStackLevels.${extra} is not a field`;
    }
    for (const bound of ["min", "max"] as const) {
      const n = l[bound];
      if (n !== undefined && (!Number.isInteger(n) || (n as number) < 0)) {
        return `smartCharging.acceptStackLevels.${bound} must be an integer of at least 0`;
      }
    }
    if (
      typeof l.min === "number" &&
      typeof l.max === "number" &&
      l.min > l.max
    ) {
      return "smartCharging.acceptStackLevels: min is above max";
    }
  }
  for (const [name, allowed] of [
    ["acceptPurposes", PURPOSES],
    ["acceptKinds", KINDS],
    ["acceptRateUnits", UNITS],
    ["profilesLostOn", LOSSES],
  ] as const) {
    const list = v[name];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length === 0) {
      return `smartCharging.${name} must be a non-empty list`;
    }
    const bad = list.find((x) => typeof x !== "string" || !allowed.includes(x));
    if (bad !== undefined) {
      return `smartCharging.${name}: ${JSON.stringify(bad)} is not one of ${allowed.join(", ")}`;
    }
    if (new Set(list).size !== list.length) {
      return `smartCharging.${name} lists a value twice`;
    }
  }
  if (
    v.applyLimit !== undefined &&
    v.applyLimit !== "applied" &&
    v.applyLimit !== "acceptedNotApplied"
  ) {
    return 'smartCharging.applyLimit must be "applied" or "acceptedNotApplied"';
  }
  return null;
}

/** The first rule of `policy` the profile breaks, or `null`. */
export function profileRefusal(
  policy: SmartChargingPolicy | undefined,
  profile: {
    readonly stackLevel: number;
    readonly chargingProfilePurpose: string;
    readonly chargingProfileKind: string;
    readonly chargingRateUnit: string;
  },
): ProfileRefusal | null {
  if (policy === undefined) return null;
  const { min = 0, max = Infinity } = policy.acceptStackLevels ?? {};
  if (profile.stackLevel < min || profile.stackLevel > max) {
    return {
      code: "InvalidStackLevel",
      message: `stackLevel ${profile.stackLevel} is outside the accepted ${min}..${max}`,
    };
  }
  if (
    policy.acceptPurposes !== undefined &&
    !policy.acceptPurposes
      .map(purposeName)
      .includes(profile.chargingProfilePurpose)
  ) {
    return {
      code: "UnsupportedPurpose",
      message: `purpose ${profile.chargingProfilePurpose} is not accepted`,
    };
  }
  if (
    policy.acceptKinds !== undefined &&
    !policy.acceptKinds.includes(profile.chargingProfileKind)
  ) {
    return {
      code: "UnsupportedKind",
      message: `kind ${profile.chargingProfileKind} is not accepted`,
    };
  }
  if (
    policy.acceptRateUnits !== undefined &&
    !policy.acceptRateUnits.includes(profile.chargingRateUnit)
  ) {
    return {
      code: "UnsupportedRateUnit",
      message: `rate unit ${profile.chargingRateUnit} is not accepted`,
    };
  }
  return null;
}
