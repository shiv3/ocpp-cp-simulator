import type { ConfigurationKey, ConfigurationValue } from "./Configuration";

export function isWriteOnlyConfigurationKey(
  key: ConfigurationKey | string,
): boolean {
  if (typeof key === "string") return key === "AuthorizationKey";
  return key.writeonly === true || key.name === "AuthorizationKey";
}

export function redactConfigurationValue(
  entry: ConfigurationValue,
): ConfigurationValue {
  if (!isWriteOnlyConfigurationKey(entry.key)) return entry;
  return {
    key: entry.key,
    value: "",
  } as ConfigurationValue;
}
