import type { ConfigurationKey, ConfigurationValueType } from "./Configuration";

/** Parsing and validation of configuration values (split out of ConfigurationStore). */
export const PARSE_FAILED = Symbol("config-parse-failed");

/**
 * Parse the wire-format string into the declared key type. Returns the
 * sentinel `PARSE_FAILED` on bad input so callers can map to `Rejected`.
 */
export function parseValue(
  key: ConfigurationKey,
  raw: string,
): ConfigurationValueType | typeof PARSE_FAILED {
  switch (key.type) {
    case "integer": {
      const n = Number(raw);
      if (!Number.isFinite(n) || !Number.isInteger(n)) return PARSE_FAILED;
      return n;
    }
    case "boolean": {
      const lower = raw.trim().toLowerCase();
      if (lower === "true") return true;
      if (lower === "false") return false;
      return PARSE_FAILED;
    }
    case "array": {
      // §5.3 specifies CSL for array-typed keys. Empty string = empty list.
      const trimmed = raw.trim();
      if (trimmed === "") return [];
      return trimmed.split(",").map((s) => s.trim());
    }
    case "string":
      return raw;
    default:
      return PARSE_FAILED;
  }
}

export function isValueAssignable(
  key: ConfigurationKey,
  value: unknown,
): value is ConfigurationValueType {
  switch (key.type) {
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value) && value.every((v) => typeof v === "string");
    case "string":
      return typeof value === "string";
    default:
      return false;
  }
}

export function isConfigurationValueValid(
  key: ConfigurationKey,
  value: ConfigurationValueType,
): boolean {
  if (typeof value === "string" && key.allowed)
    return key.allowed.includes(value);
  if (typeof value !== "number") return true;
  return (
    (key.min === undefined || value >= key.min) &&
    (key.max === undefined || value <= key.max)
  );
}
