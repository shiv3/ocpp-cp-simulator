// Where the station options meet the configuration seed
// (`chargerCapabilities.configuration`), once the store exists.
import type { ConfigurationStore } from "./ConfigurationStore";
import {
  ConfigurationSeedError,
  type ConfigurationSeed,
} from "./configurationSeed";
import {
  PARSE_FAILED,
  isConfigurationValueValid,
  parseValue,
} from "./configurationValueParsing";
import type { PowerSharingConfig } from "./PowerSharing";

/**
 * Applies a station option to the key it names. The option beats the seed: a
 * key the seed made read-only still takes it (the station sets it, the CSMS
 * cannot; it is not persisted, so it holds on every start). Where the seed's
 * range or allowed values forbid the value, or the seed reports the key
 * unsupported, the station cannot be built as asked and creation is refused.
 */
export function applyStationOption(
  configuration: ConfigurationStore,
  seed: ConfigurationSeed | undefined,
  option: string,
  key: string,
  raw: string,
): void {
  const status = configuration.applyChange(key, raw);
  const seeded =
    seed?.keys?.some((k) => k.key === key) === true ||
    seed?.unsupported?.includes(key) === true;
  if (!seeded || status === "Accepted" || status === "RebootRequired") return;
  const entry = configuration.get(key);
  const parsed =
    entry === undefined ? PARSE_FAILED : parseValue(entry.key, raw);
  if (entry === undefined || parsed === PARSE_FAILED) {
    throw new ConfigurationSeedError(
      `the station option ${option} sets ${key}, which the seed reports as unsupported or of another type`,
    );
  }
  if (!isConfigurationValueValid(entry.key, parsed)) {
    throw new ConfigurationSeedError(
      `the station option ${option} (${raw}) is outside the range or allowed values the seed gives ${key}`,
    );
  }
  configuration.setRuntimeValue(key, parsed);
}

/** A seed that cannot go with the station's features, found before they wire. */
export function assertSeedFitsFeatures(
  seed: ConfigurationSeed | undefined,
  powerSharing: PowerSharingConfig | undefined,
): void {
  const limit = powerSharing?.currentLimit?.key;
  if (limit !== undefined && seed?.unsupported?.includes(limit)) {
    throw new ConfigurationSeedError(
      `${limit} is listed unsupported but powerSharing.currentLimit.key declares it as the station's limit`,
    );
  }
}

/** Every seeded key must be a key the station has once its features wired. */
export function assertSeedApplied(
  configuration: ConfigurationStore,
  ocpp2: boolean,
): void {
  const [name] = configuration.changeInterceptors.unmetSeedKeys();
  if (name !== undefined) {
    throw new ConfigurationSeedError(
      ocpp2
        ? `${name} is not a variable of this OCPP 2.x station, or belongs to a station feature that is off; vendor-specific keys exist on OCPP 1.6 only`
        : `${name} belongs to a station feature that is off or to another OCPP version; enable the feature instead of seeding the key`,
    );
  }
}
