import type { StoredConfigurationOverride } from "../persistence/ConfigurationOverrideRepository";
import {
  CHARGE_POINT_IDENTITY_KEY,
  PENDING_IDENTITY_OVERRIDE,
} from "./chargePointIdentity";
import type { ConfigurationValue } from "./Configuration";
import {
  refine,
  type ConfigurationKeySeed,
  type ConfigurationSeed,
} from "./configurationSeed";
import type {
  ConfigurationChangeStatus,
  ConfigurationStore,
} from "./ConfigurationStore";

type ChangeInterceptor = (rawValue: string) => ConfigurationChangeStatus;

/**
 * Per-key handlers that answer a ChangeConfiguration themselves, storing
 * nothing in the key (the key keeps showing its current value). Without a
 * host that renames the charge point, `ChargePointIdentity` is Rejected
 * (#924). Kept beside `ConfigurationStore`, which consults it in
 * `applyChange` after the unknown-key and ReadOnly checks.
 */
export class ConfigurationChangeInterceptors {
  private identityRenamable = false;
  /** Keys the station is declared not to have (`chargerCapabilities.configuration.unsupported`):
   *  the store holds no entry for them, and a 2.x Device Model lookup of
   *  their variable answers UnknownVariable instead of MissingDevModelInfo. */
  private readonly unsupported = new Set<string>();
  /** The seed's rules for keys a station feature defines after the store is
   *  built: applied when the key is first defined. */
  private readonly lateSeeds = new Map<string, ConfigurationKeySeed>();
  /** #569: keys a host reports read-only while a predicate holds. */
  private readonly readOnlyWhile = new Map<string, () => boolean>();
  private readonly handlers = new Map<string, ChangeInterceptor>([
    [CHARGE_POINT_IDENTITY_KEY, () => "Rejected"],
  ]);

  get(name: string): ChangeInterceptor | undefined {
    return this.handlers.get(name);
  }

  /**
   * Installs a handler for a ChangeConfiguration of `name` that decides the
   * status itself and leaves the stored value alone (#924: the pending
   * identity is not the key's value, `GetConfiguration` keeps reporting the
   * active one). `null` removes it.
   */
  set(name: string, handler: ChangeInterceptor | null): void {
    if (handler) this.handlers.set(name, handler);
    else this.handlers.delete(name);
    if (name === CHARGE_POINT_IDENTITY_KEY) {
      this.identityRenamable = handler !== null;
    }
  }

  /** Record the keys the station does not have. */
  markUnsupported(names: readonly string[] | undefined): void {
    for (const name of names ?? []) this.unsupported.add(name);
  }

  /**
   * `chargerCapabilities.configuration`: the keys the station does not have,
   * and the keys the seed sets that no entry has yet (`isDefined` false): a
   * feature defines them later, and {@link admit} applies the seed then.
   */
  applySeed(
    seed: ConfigurationSeed | undefined,
    isDefined: (name: string) => boolean,
  ): void {
    this.markUnsupported(seed?.unsupported);
    for (const entry of seed?.keys ?? []) {
      if (!isDefined(entry.key)) this.lateSeeds.set(entry.key, entry);
    }
  }

  /** What to store for a key being defined for the first time: `null` when
   *  the station is declared not to have it, else the entry under the seed. */
  admit(entry: ConfigurationValue): ConfigurationValue | null {
    const name = entry.key.name;
    if (this.unsupported.has(name)) return null;
    const late = this.lateSeeds.get(name);
    if (late === undefined) return entry;
    this.lateSeeds.delete(name);
    return refine(entry, late);
  }

  /** Seeded keys no feature defined: the seed names a key this station
   *  does not have. */
  unmetSeedKeys(): string[] {
    return [...this.lateSeeds.keys()];
  }

  isUnsupported(name: string): boolean {
    return this.unsupported.has(name);
  }

  /** Whether the host of this charge point can rename it (#924). Until a
   *  host installs its handler `ChargePointIdentity` is reported read-only,
   *  because every write to it is answered Rejected (standalone CLI, browser
   *  local mode, SOAP). */
  isReadOnlyOnThisHost(name: string): boolean {
    if (this.readOnlyWhile.get(name)?.() === true) return true;
    return name === CHARGE_POINT_IDENTITY_KEY && !this.identityRenamable;
  }

  /**
   * #569: report `name` read-only while `predicate` holds (`SimCsmsUrl`
   * while its opt-in is off, when every write is answered Rejected). `null`
   * removes it.
   */
  setReadOnlyWhile(name: string, predicate: (() => boolean) | null): void {
    if (predicate) this.readOnlyWhile.set(name, predicate);
    else this.readOnlyWhile.delete(name);
  }
}

/** The raw overrides stored for a charge point (the CSMS-changed values),
 *  without the pending identity: what a rebuild must carry over when there
 *  is no state database to read them back from (#924). */
export function storedOverrides(
  store: ConfigurationStore,
): StoredConfigurationOverride[] {
  return store
    .storedOverrides()
    .filter((row) => row.key !== PENDING_IDENTITY_OVERRIDE);
}

/** Put {@link storedOverrides} of another instance back: stored and applied
 *  like at construction. */
export function restoreStoredOverrides(
  store: ConfigurationStore,
  rows: readonly StoredConfigurationOverride[],
): void {
  for (const { key, value } of rows) {
    store.storeOverride(key, value);
    store.applyStoredOverride(key, value);
  }
}
