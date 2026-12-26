// The starting configuration a station is given (`chargerCapabilities.configuration`).
//
// Precedence, lowest first, for the value of one key:
//   1. the built-in default (`defaultConfiguration`);
//   2. this seed (value, read-only flag, range, allowed values);
//   3. a value the CSMS changed that the state database kept: put back only
//      when the seeded key is writable and the value still fits its rules;
//   4. the station options that name a key (WebSocketPingInterval,
//      SecurityProfile, AuthorizationKey, CpoName), applied after the store
//      exists.
// The seed builds the entry list the store starts from, so a seeded key is the
// key the station reads: GetConfiguration, ChangeConfiguration, GetVariables,
// SetVariables and every behaviour that reads the store see one definition.

import type {
  Configuration,
  ConfigurationKey,
  ConfigurationKeyType,
  ConfigurationValue,
  ConfigurationValueType,
} from "./Configuration";
import { ConfigurationKeys, defaultConfiguration } from "./Configuration";
import type { ChargePoint } from "./ChargePoint";
import { isOcpp2Version } from "../types/OcppVersion";
import { ACCESS_KEYS } from "./configurationAccessKeys";
import {
  isConfigurationValueValid,
  isValueAssignable,
} from "./configurationValueParsing";

export interface ConfigurationKeySeed {
  readonly key: string;
  readonly value?: string | number | boolean | readonly string[];
  readonly readonly?: boolean;
  readonly type?: ConfigurationKeyType;
  readonly min?: number;
  readonly max?: number;
  readonly allowed?: readonly string[];
  readonly maxItems?: number;
}

export interface ConfigurationSeed {
  readonly keys?: readonly ConfigurationKeySeed[];
  readonly unsupported?: readonly string[];
}

/** A seed that cannot be applied to this station. */
export class ConfigurationSeedError extends Error {
  constructor(message: string) {
    super(`chargerCapabilities.configuration: ${message}`);
    this.name = "ConfigurationSeedError";
  }
}

/**
 * Keys the seed may not touch: the transport owns the credentials and the
 * identity (a seeded value would be shown but never used), and the CSMS URL
 * is the station's own.
 */
const PROTECTED_KEYS: ReadonlySet<string> = new Set([
  "SecurityProfile",
  "AuthorizationKey",
  "ChargePointIdentity",
  "OcppServer",
]);

/** Standard 1.6 keys the simulator defines but leaves out of the default list. */
const STANDARD_UNLISTED: ReadonlyMap<string, ConfigurationKey> = new Map([
  ["BlinkRepeat", ConfigurationKeys.Core.BlinkRepeat],
  ["LightIntensity", ConfigurationKeys.Core.LightIntensity],
]);

const KEY_NAME = /^[\x21-\x7e]{1,50}$/;

const typeOfValue = (value: unknown): ConfigurationKeyType | undefined => {
  if (typeof value === "number") return "integer";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) return "array";
  return undefined;
};

/**
 * Why `seed` is malformed on its own, or `null`: what can be said without
 * knowing the station. {@link seedConfiguration} adds the checks against the
 * station's keys.
 */
export function configurationSeedProblem(seed: unknown): string | null {
  if (typeof seed !== "object" || seed === null || Array.isArray(seed)) {
    return "configuration must be an object";
  }
  const { keys, unsupported, ...rest } = seed as Record<string, unknown>;
  const extra = Object.keys(rest)[0];
  if (extra !== undefined) return `configuration.${extra} is not a field`;
  const names = new Set<string>();
  if (keys !== undefined) {
    if (!Array.isArray(keys)) return "configuration.keys must be an array";
    for (const entry of keys) {
      const problem = keySeedProblem(entry);
      if (problem !== null) return problem;
      const name = (entry as { key: string }).key;
      if (names.has(name)) return `configuration.keys lists ${name} twice`;
      names.add(name);
    }
  }
  if (unsupported !== undefined) {
    if (!Array.isArray(unsupported)) {
      return "configuration.unsupported must be an array";
    }
    const seen = new Set<string>();
    for (const name of unsupported) {
      if (typeof name !== "string" || !KEY_NAME.test(name)) {
        return "configuration.unsupported holds key names (printable ASCII, at most 50 characters)";
      }
      if (names.has(name)) {
        return `configuration names ${name} both in keys and in unsupported`;
      }
      if (seen.has(name))
        return `configuration.unsupported lists ${name} twice`;
      seen.add(name);
    }
  }
  return null;
}

function keySeedProblem(entry: unknown): string | null {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return "configuration.keys entries must be objects";
  }
  const e = entry as Record<string, unknown>;
  const allowedFields = [
    "key",
    "value",
    "readonly",
    "type",
    "min",
    "max",
    "allowed",
    "maxItems",
  ];
  const stray = Object.keys(e).find((f) => !allowedFields.includes(f));
  if (stray !== undefined)
    return `configuration.keys[].${stray} is not a field`;
  if (typeof e.key !== "string" || !KEY_NAME.test(e.key)) {
    return "configuration.keys[].key must be printable ASCII without spaces, at most 50 characters";
  }
  const where = `configuration key ${e.key}`;
  if (e.readonly !== undefined && typeof e.readonly !== "boolean") {
    return `${where}: readonly must be a boolean`;
  }
  const inferred = typeOfValue(e.value);
  if (e.value !== undefined && inferred === undefined) {
    return `${where}: value must be an integer, string, boolean or list of strings`;
  }
  if (
    e.type !== undefined &&
    !["integer", "string", "boolean", "array"].includes(e.type as string)
  ) {
    return `${where}: type must be integer, string, boolean or array`;
  }
  const type = (e.type as ConfigurationKeyType | undefined) ?? inferred;
  if (e.value !== undefined && type !== undefined) {
    const probe = { type } as ConfigurationKey;
    if (!isValueAssignable(probe, e.value)) {
      return `${where}: value does not match type ${type}`;
    }
  }
  for (const bound of ["min", "max"] as const) {
    const n = e[bound];
    if (n === undefined) continue;
    if (type !== undefined && type !== "integer") {
      return `${where}: ${bound} applies to an integer key`;
    }
    if (typeof n !== "number" || !Number.isInteger(n)) {
      return `${where}: ${bound} must be an integer`;
    }
  }
  if (typeof e.min === "number" && typeof e.max === "number" && e.min > e.max) {
    return `${where}: min is above max`;
  }
  if (e.allowed !== undefined) {
    if (
      !Array.isArray(e.allowed) ||
      !e.allowed.every((a) => typeof a === "string")
    ) {
      return `${where}: allowed must be a list of strings`;
    }
    if (type === "integer" || type === "boolean") {
      return `${where}: allowed applies to a string or list key`;
    }
  }
  if (e.maxItems !== undefined) {
    if (
      typeof e.maxItems !== "number" ||
      !Number.isInteger(e.maxItems) ||
      e.maxItems < 0
    ) {
      return `${where}: maxItems must be a non-negative integer`;
    }
    if (type !== undefined && type !== "array") {
      return `${where}: maxItems applies to a list key`;
    }
  }
  return null;
}

/** The entries the store of `cp` starts from: its defaults with `seed` applied. */
export function seededDefaults(
  cp: ChargePoint,
  seed: ConfigurationSeed | undefined,
): Configuration {
  return seedConfiguration(defaultConfiguration(cp), seed, {
    ocpp2: isOcpp2Version(cp.ocppVersion),
  });
}

/**
 * The entries a station starts with: `defaults` with `seed` applied. Throws
 * {@link ConfigurationSeedError} for a seed this station cannot take, so a
 * wrong blueprint fails when the station is made instead of being ignored.
 *
 * - a key in `defaults` (or a standard key the simulator leaves out of the
 *   list) keeps its type and may only be narrowed: its range, allowed values
 *   and a read-only flag can tighten, never widen (a built-in read-only key
 *   stays read-only, the #569 rule: acceptance implies implemented behaviour);
 * - any other name is a vendor-specific key (1.6 only; a 2.x station answers
 *   only for Device Model variables);
 * - `unsupported` removes keys, so they are unknown to every reader.
 */
export function seedConfiguration(
  defaults: Configuration,
  seed: ConfigurationSeed | undefined,
  options: { readonly ocpp2: boolean },
): Configuration {
  if (seed === undefined) return defaults;
  const problem = configurationSeedProblem(seed);
  if (problem !== null) throw new ConfigurationSeedError(problem);
  const byName = new Map<string, ConfigurationValue>(
    defaults.map((entry) => [entry.key.name, entry]),
  );
  const reserved = new Set<string>(
    Object.values(ConfigurationKeys).flatMap((group) =>
      Object.values(group).map((k) => (k as ConfigurationKey).name),
    ),
  );
  for (const name of seed.unsupported ?? []) {
    if (PROTECTED_KEYS.has(name)) {
      throw new ConfigurationSeedError(
        `${name} cannot be unsupported: the station needs it`,
      );
    }
    byName.delete(name);
  }
  for (const entry of seed.keys ?? []) {
    const name = entry.key;
    if (PROTECTED_KEYS.has(name)) {
      throw new ConfigurationSeedError(
        `${name} is set through the station options (securityProfile, authorizationKey, wsUrl, cpId), not the seed`,
      );
    }
    const existing =
      byName.get(name) ??
      (options.ocpp2 || !STANDARD_UNLISTED.has(name)
        ? undefined
        : {
            key: STANDARD_UNLISTED.get(name) as ConfigurationKey,
            value: undefined as unknown as ConfigurationValueType,
          });
    // A key of a station feature, or one that does not exist: the features
    // define their keys when the station is built, and the seed applies then
    // (ConfigurationChangeInterceptors); a key nobody defines is refused.
    if (existing === undefined && (reserved.has(name) || options.ocpp2)) {
      continue;
    }
    byName.set(name, existing ? refine(existing, entry) : vendorKey(entry));
  }
  return [...byName.values()];
}

function check(
  entry: ConfigurationKeySeed,
  key: ConfigurationKey,
  value: ConfigurationValueType,
): void {
  if (!isValueAssignable(key, value)) {
    throw new ConfigurationSeedError(
      `${key.name}: value does not match type ${key.type}`,
    );
  }
  if (!isConfigurationValueValid(key, value)) {
    throw new ConfigurationSeedError(
      `${entry.key}: the value ${JSON.stringify(value)}${
        entry.value === undefined ? " (the default; give a value)" : ""
      } breaks the key's own range, allowed values or length`,
    );
  }
}

function vendorKey(entry: ConfigurationKeySeed): ConfigurationValue {
  const type = entry.type ?? typeOfValue(entry.value);
  if (entry.value === undefined || type === undefined) {
    throw new ConfigurationSeedError(
      `${entry.key} is not a built-in key, so it needs a value`,
    );
  }
  const key: ConfigurationKey = {
    name: entry.key,
    required: false,
    readonly: entry.readonly ?? false,
    type,
    ...(entry.min !== undefined && { min: entry.min }),
    ...(entry.max !== undefined && { max: entry.max }),
    ...(entry.allowed !== undefined && { allowed: entry.allowed }),
    ...(entry.maxItems !== undefined && { maxItems: entry.maxItems }),
  };
  const value = entry.value as ConfigurationValueType;
  check(entry, key, value);
  return { key, value } as ConfigurationValue;
}

export function refine(
  existing: ConfigurationValue,
  entry: ConfigurationKeySeed,
): ConfigurationValue {
  const def = existing.key;
  const name = def.name;
  if (entry.type !== undefined && entry.type !== def.type) {
    throw new ConfigurationSeedError(
      `${name} is a ${def.type} key, not ${entry.type}`,
    );
  }
  for (const bound of ["min", "max"] as const) {
    if (entry[bound] !== undefined && def.type !== "integer") {
      throw new ConfigurationSeedError(
        `${name}: ${bound} applies to an integer key, and ${name} is a ${def.type} key`,
      );
    }
  }
  if (
    entry.allowed !== undefined &&
    def.type !== "string" &&
    def.type !== "array"
  ) {
    throw new ConfigurationSeedError(
      `${name}: allowed applies to a string or list key, and ${name} is a ${def.type} key`,
    );
  }
  if (entry.maxItems !== undefined && def.type !== "array") {
    throw new ConfigurationSeedError(
      `${name}: maxItems applies to a list key, and ${name} is a ${def.type} key`,
    );
  }
  if (entry.readonly !== undefined && ACCESS_KEYS.has(name)) {
    throw new ConfigurationSeedError(
      `${name} is made read-only through ${ACCESS_KEYS.get(name)}, not through readonly`,
    );
  }
  if (entry.readonly === false && def.readonly) {
    throw new ConfigurationSeedError(
      `${name} is read-only in the simulator: it has no behaviour for a write, so it cannot be made writable`,
    );
  }
  if (def.min !== undefined && entry.min !== undefined && entry.min < def.min) {
    throw new ConfigurationSeedError(
      `${name}: min ${entry.min} is below the key's own minimum ${def.min}`,
    );
  }
  if (def.max !== undefined && entry.max !== undefined && entry.max > def.max) {
    throw new ConfigurationSeedError(
      `${name}: max ${entry.max} is above the key's own maximum ${def.max}`,
    );
  }
  if (
    def.allowed !== undefined &&
    entry.allowed !== undefined &&
    !entry.allowed.every((a) => def.allowed?.includes(a))
  ) {
    throw new ConfigurationSeedError(
      `${name}: allowed lists a value the key itself does not accept`,
    );
  }
  const key: ConfigurationKey = {
    ...def,
    readonly: entry.readonly ?? def.readonly,
    ...(entry.min !== undefined && { min: entry.min }),
    ...(entry.max !== undefined && { max: entry.max }),
    ...(entry.allowed !== undefined && { allowed: entry.allowed }),
    ...(entry.maxItems !== undefined && { maxItems: entry.maxItems }),
  };
  const value = (entry.value ?? existing.value) as
    ConfigurationValueType | undefined;
  if (value === undefined) {
    throw new ConfigurationSeedError(
      `${name} is not in the station's default list, so it needs a value`,
    );
  }
  check(entry, key, value);
  return { key, value } as ConfigurationValue;
}
