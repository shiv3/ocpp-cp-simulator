// OCPP 2.x network profile failover (2.0.1 / 2.1 Part 2 use cases B09 and
// B10): which stored NetworkConnectionProfile each connection attempt uses.
// Pure, apart from the callbacks the caller passes in.
import {
  checkNetworkProfile,
  NETWORK_PROFILE_SLOT_MAX,
  NETWORK_PROFILE_SLOT_MIN,
  type NetworkConnectionProfile,
  type NetworkProfileStore,
} from "./networkProfiles";

/** The `NetworkConfigurationPriority` values a station can hold. */
export const NETWORK_SLOT_VALUES: readonly string[] = Array.from(
  { length: NETWORK_PROFILE_SLOT_MAX - NETWORK_PROFILE_SLOT_MIN + 1 },
  (_, i) => String(NETWORK_PROFILE_SLOT_MIN + i),
);

/** `NetworkProfileConnectionAttempts` default (B10.FR.03: attempts per
 *  entry of NetworkConfigurationPriority). */
export const DEFAULT_NETWORK_PROFILE_CONNECTION_ATTEMPTS = 3;

/** The value `ActiveNetworkProfile` reports while the connection does not
 *  use a stored profile (the station's own configured URL). */
export const NO_ACTIVE_NETWORK_PROFILE = -1;

/**
 * The slots of a `NetworkConfigurationPriority` value, in order. `undefined`
 * when the value is not a comma separated list of distinct slot numbers
 * (an empty value is an empty list).
 */
export function parseNetworkPriority(raw: string): number[] | undefined {
  if (raw.trim() === "") return [];
  const slots: number[] = [];
  for (const part of raw.split(",")) {
    if (!NETWORK_SLOT_VALUES.includes(part.trim())) return undefined;
    const slot = Number(part.trim());
    if (slots.includes(slot)) return undefined;
    slots.push(slot);
  }
  return slots;
}

/**
 * B10.FR.01 / B10.FR.02: a `NetworkConfigurationPriority` is acceptable when
 * every slot in it holds a stored profile. `undefined` when it is, else why
 * not (the `additionalInfo` B10.FR.02 recommends: which slot and why).
 */
export function networkPriorityProblem(
  raw: string,
  store: Pick<NetworkProfileStore, "get">,
): string | undefined {
  const slots = parseNetworkPriority(raw);
  if (slots === undefined) {
    return "not a comma separated list of distinct configuration slots";
  }
  const empty = slots.find((slot) => store.get(slot) === undefined);
  return empty === undefined
    ? undefined
    : `configurationSlot ${empty} holds no NetworkConnectionProfile`;
}

export interface FailoverEntry {
  readonly slot: number;
  readonly profile: NetworkConnectionProfile;
}

export interface FailoverSkip {
  readonly slot: number;
  readonly reason: string;
}

export interface UsableProfilesInput {
  readonly priority: readonly number[];
  readonly store: Pick<NetworkProfileStore, "get">;
  /** The station's wire version, `OCPP-2.0.1` or `OCPP-2.1`. */
  readonly ocppVersion: string;
  readonly currentSecurityProfile: number;
  readonly allowSecurityProfileDowngrade: boolean;
}

/** The `ocppVersion` of a NetworkConnectionProfile a station of `version`
 *  can use. */
const PROFILE_VERSIONS: Readonly<Record<string, readonly string[]>> = {
  "OCPP-2.0.1": ["OCPP20", "OCPP201"],
  "OCPP-2.1": ["OCPP21"],
};

/**
 * The entries of `priority` the station can connect with, in order, and the
 * ones it skips and why. A slot is skipped when
 * - it holds no profile (it was never set, or the simulator restarted:
 *   profiles are kept in memory only);
 * - its `ocppVersion` is another version than the station speaks (the
 *   station never offers a version the profile did not ask for);
 * - it would lower the security profile in force and
 *   `AllowSecurityProfileDowngrade` does not allow it (B09.FR.04; no silent
 *   downgrade at activation either).
 */
export function usableNetworkProfiles(input: UsableProfilesInput): {
  entries: FailoverEntry[];
  skipped: FailoverSkip[];
} {
  const entries: FailoverEntry[] = [];
  const skipped: FailoverSkip[] = [];
  for (const slot of input.priority) {
    const profile = input.store.get(slot);
    if (profile === undefined) {
      skipped.push({ slot, reason: "holds no profile" });
      continue;
    }
    const versions = PROFILE_VERSIONS[input.ocppVersion];
    if (
      profile.ocppVersion !== undefined &&
      versions !== undefined &&
      !versions.includes(profile.ocppVersion)
    ) {
      skipped.push({
        slot,
        reason: `ocppVersion ${profile.ocppVersion} is not ${input.ocppVersion}`,
      });
      continue;
    }
    const verdict = checkNetworkProfile({
      configurationSlot: slot,
      profile,
      currentSecurityProfile: input.currentSecurityProfile,
      allowSecurityProfileDowngrade: input.allowSecurityProfileDowngrade,
    });
    if (!verdict.accepted) {
      skipped.push({
        slot,
        reason: `${verdict.reasonCode}: ${verdict.additionalInfo}`,
      });
      continue;
    }
    entries.push({ slot, profile });
  }
  return { entries, skipped };
}

export interface FailoverHooks {
  /** A connection attempt is about to use `entry`. */
  readonly onSelect?: (entry: FailoverEntry) => void;
  /** An attempt on `entry` has switched to it from `previous`, a slot or
   *  `null` for the station's own URL / no earlier connection. Called when
   *  the connection opened, before the station's open handling. */
  readonly onConnected?: (
    entry: FailoverEntry,
    previous: number | null,
  ) => void;
  /** The attempts on `from` ran out; the next attempt uses `to`
   *  (`from === to` when only one entry is usable). */
  readonly onAdvance?: (from: FailoverEntry, to: FailoverEntry) => void;
}

/**
 * Chooses the NetworkConnectionProfile of each connection attempt.
 *
 * - B10.FR.04: a new pool (built at every connect, which a reboot is) starts
 *   at the first entry.
 * - B10.FR.03: each entry gets `attemptsPerEntry` attempts, then the next
 *   entry is tried.
 * - B10.FR.07 / B10.FR.08 / B10.FR.09: after the last entry the first is
 *   tried again, and nothing ever stops the retries. After a connection was
 *   lost, the entry that connected is the one retried first (its failures
 *   restart from zero when it opens).
 *
 * Has the shape of `SupervisionUrlPool` (`next`, `current`, `onSuccess`,
 * `onFailure`) so the transport takes either.
 */
export class NetworkProfileFailover {
  private index = 0;
  private failures = 0;
  private connected: number | null;

  constructor(
    private readonly entries: readonly FailoverEntry[],
    private readonly attemptsPerEntry: number,
    private readonly hooks: FailoverHooks = {},
    /** The slot the station was connected through before this pool. */
    previousSlot: number | null = null,
  ) {
    if (entries.length === 0) {
      throw new Error("NetworkProfileFailover needs at least one entry");
    }
    this.connected = previousSlot;
  }

  /** The entry the next attempt uses. */
  currentEntry(): FailoverEntry {
    return this.entries[this.index]!;
  }

  /** The URL of {@link currentEntry}: what the transport connects to. */
  current(): string {
    return this.currentEntry().profile.ocppCsmsUrl;
  }

  next(): string {
    this.hooks.onSelect?.(this.currentEntry());
    return this.current();
  }

  onSuccess(): void {
    const entry = this.currentEntry();
    const previous = this.connected;
    this.failures = 0;
    this.connected = entry.slot;
    this.hooks.onConnected?.(entry, previous);
  }

  onFailure(): void {
    this.failures++;
    if (this.failures < Math.max(1, this.attemptsPerEntry)) return;
    const from = this.currentEntry();
    this.index = (this.index + 1) % this.entries.length;
    this.failures = 0;
    this.hooks.onAdvance?.(from, this.currentEntry());
  }
}
