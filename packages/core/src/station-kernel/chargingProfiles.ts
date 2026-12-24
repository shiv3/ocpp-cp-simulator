/**
 * The charging profiles of a station as state (docs/analyses/station-core.md,
 * slice `chargingProfiles`): the profiles the CSMS installed, in two layers.
 * The station layer is what a profile for `connectorId` 0 is (1.6 §3.13.3:
 * `ChargePointMaxProfile`, and a station-wide `TxDefaultProfile`; 2.x
 * `ChargingStationMaxProfile` and the profile of EVSE 0), and a connector's own
 * layer holds its `TxDefaultProfile` and `TxProfile`. Plain JSON, absent from
 * the document while there is no profile at all. Every change is a pure
 * function from the slice to the next one.
 *
 * Composition, the profile that is in force at a moment and the limit it gives,
 * stays where it was (`ChargingScheduleResolver`, `ScheduleLimiter`): this file
 * only keeps and changes the lists.
 *
 * Nothing in this directory may import anything outside it.
 */

export interface ChargingPeriodValue {
  readonly startPeriod: number;
  readonly limit: number;
  readonly numberPhases?: number;
}

/** A profile as the station keeps it (the JSON of `ActiveChargingProfile`). */
export interface ChargingProfileValue {
  readonly chargingProfileId: number;
  readonly connectorId: number;
  readonly stackLevel: number;
  readonly chargingProfilePurpose: string;
  readonly chargingProfileKind: string;
  readonly chargingRateUnit: string;
  readonly recurrencyKind?: string;
  /** ISO 8601. */
  readonly validFrom?: string;
  readonly validTo?: string;
  readonly startSchedule?: string;
  /** Seconds. */
  readonly duration?: number;
  readonly minChargingRate?: number;
  readonly chargingSchedulePeriods: readonly ChargingPeriodValue[];
}

export interface ChargingProfilesState {
  /** Profiles for `connectorId` 0. */
  readonly station?: readonly ChargingProfileValue[];
  /** A connector's own profiles, by its id; on 2.x those of its EVSE, by the id
   *  of its first connector. */
  readonly connectors?: Readonly<
    Record<string, readonly ChargingProfileValue[]>
  >;
}

/** The layer a list belongs to: `0` for the station, else a connector id. */
export type ProfileLayer = number;

export interface ProfileRemoveCriteria {
  readonly profileId?: number | null;
  readonly purpose?: string | null;
  readonly stackLevel?: number | null;
}

export interface ApplyProfileOptions {
  /**
   * Also replace the profile that has the same `stackLevel` and
   * `chargingProfilePurpose` (OCPP 1.6 SetChargingProfile, #594). Off for 2.x,
   * which keeps replacing by id only.
   */
  readonly replaceSameSlot?: boolean;
}

const NONE: readonly ChargingProfileValue[] = [];

/** The profiles of one layer, in the order they were installed. */
export function profilesOf(
  state: ChargingProfilesState | undefined,
  layer: ProfileLayer,
): readonly ChargingProfileValue[] {
  if (!state) return NONE;
  if (layer === 0) return state.station ?? NONE;
  const connectors = state.connectors;
  return connectors && Object.hasOwn(connectors, layer)
    ? connectors[layer]
    : NONE;
}

/** The number of profiles in all layers. */
export const countProfiles = (
  state: ChargingProfilesState | undefined,
): number =>
  Object.values(state?.connectors ?? {}).reduce(
    (sum, profiles) => sum + profiles.length,
    state?.station?.length ?? 0,
  );

/** `state` with the list of `layer` replaced; absent when no layer holds a
 *  profile. */
export function withProfiles(
  state: ChargingProfilesState | undefined,
  layer: ProfileLayer,
  profiles: readonly ChargingProfileValue[],
): ChargingProfilesState | undefined {
  let station = state?.station;
  const connectors: Record<string, readonly ChargingProfileValue[]> = {
    ...state?.connectors,
  };
  if (layer === 0) station = profiles;
  else if (profiles.length > 0) connectors[layer] = profiles;
  else delete connectors[layer];
  const hasConnectors = Object.keys(connectors).length > 0;
  const hasStation = station !== undefined && station.length > 0;
  if (!hasStation && !hasConnectors) return undefined;
  return {
    ...(hasStation ? { station } : {}),
    ...(hasConnectors ? { connectors } : {}),
  };
}

/**
 * `profiles` with `profile` in place of any profile with the same id (§5.16:
 * SetChargingProfile.req with an existing chargingProfileId is an update, not
 * an insert), and whether one was replaced.
 */
export function upsertProfile<P extends ChargingProfileValue>(
  profiles: readonly P[],
  profile: P,
  options: ApplyProfileOptions = {},
): { profiles: P[]; replaced: boolean } {
  const others = profiles.filter(
    (p) =>
      p.chargingProfileId !== profile.chargingProfileId &&
      !(
        options.replaceSameSlot &&
        p.stackLevel === profile.stackLevel &&
        p.chargingProfilePurpose === profile.chargingProfilePurpose
      ),
  );
  return {
    profiles: [...others, profile],
    replaced: others.length < profiles.length,
  };
}

/** Split `profiles` into those matching every given criterion and the rest. */
export function partitionProfiles<P extends ChargingProfileValue>(
  profiles: readonly P[],
  criteria: ProfileRemoveCriteria,
): { kept: P[]; removed: P[] } {
  const kept: P[] = [];
  const removed: P[] = [];
  for (const profile of profiles) {
    const matches =
      (criteria.profileId == null ||
        profile.chargingProfileId === criteria.profileId) &&
      (criteria.purpose == null ||
        profile.chargingProfilePurpose === criteria.purpose) &&
      (criteria.stackLevel == null ||
        profile.stackLevel === criteria.stackLevel);
    (matches ? removed : kept).push(profile);
  }
  return { kept, removed };
}
