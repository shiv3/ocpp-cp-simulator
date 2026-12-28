import type { ActiveChargingProfile } from "../connector/Connector";
import { isScheduleInEffect } from "../connector/ChargingScheduleResolver";
import type { ChargingProfilePurposeType } from "../types/OcppTypes";
import {
  countProfiles,
  partitionProfiles,
  profilesOf,
  upsertProfile,
  withProfiles,
  type ChargingProfileValue,
} from "../../../station-kernel/chargingProfiles";
import { StationState } from "../services/StationState";
import type { SmartChargingPolicy } from "./smartChargingPolicy";

// The pure functions live in the station kernel (`chargingProfiles.ts`);
// re-exported for the existing import sites.
export { partitionProfiles, upsertProfile };

export interface ProfileRemoveCriteria {
  profileId?: number;
  purpose?: ChargingProfilePurposeType;
  stackLevel?: number;
}

export interface ApplyChargingProfileOptions {
  /**
   * Also replace the profile that has the same `stackLevel` and
   * `chargingProfilePurpose` (OCPP 1.6 SetChargingProfile, #594). Off for
   * 2.x, which keeps replacing by id only.
   */
  replaceSameSlot?: boolean;
}

/**
 * The window onto the charging profiles of the station (docs/analyses/
 * station-core.md, slice `chargingProfiles`, `station-kernel/
 * chargingProfiles.ts`): the lists live in the station's state document, and
 * this class keeps none. The station layer is the profiles a CSMS installs
 * with `SetChargingProfile.req` and `connectorId = 0` (OCPP 1.6 §3.13.3):
 *
 * - `ChargePointMaxProfile`: an overall cap on the station's total draw
 *   that combines (via `min`) with per-connector Tx layers.
 * - `TxDefaultProfile` (connectorId = 0): a station-wide default Tx layer
 *   used by any connector that doesn't have its own `TxDefaultProfile`.
 *
 * {@link layer} gives the same window onto the list of one connector, so the
 * composite-schedule code that has to walk both layers reads them the same
 * way. Composition (which profile is in force, the limit it gives) stays in
 * `getActive` and the resolver, not in the slice.
 */
export class ChargingProfileStore {
  /** `chargerCapabilities.smartCharging`: what the station accepts, applies
   *  and forgets; absent, the standard behaviour. */
  policy: SmartChargingPolicy | undefined;

  constructor(
    private readonly state: StationState = new StationState(),
    /** The connector under which the profiles of `connectorId` are kept: a 2.x
     *  profile is of the EVSE, whichever connector is in use (#628). */
    private readonly holderOf: (connectorId: number) => number = (id) => id,
  ) {}

  /** The window onto the profiles of connector `connectorId`, on 2.x of its
   *  EVSE (0: the station). */
  layer(connectorId: number): ChargingProfileLayer {
    return new ChargingProfileLayer(this.state, this.holderOf(connectorId));
  }

  /** How many profiles the station has, in all layers. */
  installed(): number {
    return countProfiles(this.state.get("chargingProfiles"));
  }

  /** No layer holds a profile: the slice is absent then (`withProfiles`). */
  isEmpty(): boolean {
    return this.state.get("chargingProfiles") === undefined;
  }

  /** @returns whether a profile with the same id was replaced. */
  add(
    profile: ActiveChargingProfile,
    options: ApplyChargingProfileOptions = {},
  ): boolean {
    return this.layer(0).add(profile, options);
  }

  /** Remove the profiles matching every given criterion and return them. */
  take(criteria: ProfileRemoveCriteria): ActiveChargingProfile[] {
    return this.layer(0).take(criteria);
  }

  all(): ActiveChargingProfile[] {
    return this.layer(0).all();
  }

  /**
   * Highest-stackLevel, currently-valid profile matching the given
   * purpose. Returns `null` if none. Validity respects `validFrom` /
   * `validTo` if set; missing bounds count as "always valid" on that side.
   * A profile whose schedule `duration` has elapsed is skipped, so the next
   * lower stackLevel applies (1.6 errata 3.43).
   */
  getActive(
    purpose: ChargingProfilePurposeType,
    now: Date = new Date(),
    transactionStart: Date | null = null,
  ): ActiveChargingProfile | null {
    if (this.isEmpty()) return null;
    const candidates = this.all().filter((p) => {
      if (p.chargingProfilePurpose !== purpose) return false;
      if (p.validFrom && new Date(p.validFrom) > now) return false;
      if (p.validTo && new Date(p.validTo) <= now) return false;
      return isScheduleInEffect(p, transactionStart, now);
    });
    if (candidates.length === 0) return null;
    return candidates.reduce((best, c) =>
      c.stackLevel > best.stackLevel ? c : best,
    );
  }
}

/** The list of one layer of the `chargingProfiles` slice: read and changed in
 *  place in the station's document, never copied. */
export class ChargingProfileLayer {
  constructor(
    private readonly state: StationState,
    private readonly connectorId: number,
  ) {}

  /** The profiles in the order they were installed (a copy). */
  all(): ActiveChargingProfile[] {
    return [
      ...(profilesOf(
        this.state.get("chargingProfiles"),
        this.connectorId,
      ) as readonly ActiveChargingProfile[]),
    ];
  }

  /** @returns whether a profile with the same id was replaced. */
  add(
    profile: ActiveChargingProfile,
    options: ApplyChargingProfileOptions = {},
  ): boolean {
    return this.change((current) => {
      const { profiles, replaced } = upsertProfile(current, profile, options);
      return { profiles, result: replaced };
    });
  }

  /** Remove the profiles matching every given criterion and return them. */
  take(criteria: ProfileRemoveCriteria): ActiveChargingProfile[] {
    return this.change((current) => {
      const { kept, removed } = partitionProfiles(current, criteria);
      return { profiles: kept, result: removed };
    });
  }

  /** Replace the whole list. */
  set(profiles: readonly ActiveChargingProfile[]): void {
    this.change(() => ({ profiles: [...profiles], result: undefined }));
  }

  private change<R>(
    step: (current: ActiveChargingProfile[]) => {
      readonly profiles: readonly ChargingProfileValue[];
      readonly result: R;
    },
  ): R {
    return this.state.apply("chargingProfiles", (current) => {
      const { profiles, result } = step([
        ...(profilesOf(
          current,
          this.connectorId,
        ) as readonly ActiveChargingProfile[]),
      ]);
      return {
        next: withProfiles(current, this.connectorId, profiles),
        result,
      };
    });
  }
}

/** The station store as the rest of the station reads it. */
export type StationProfilesView = Pick<
  ChargingProfileStore,
  "all" | "getActive" | "policy"
>;
