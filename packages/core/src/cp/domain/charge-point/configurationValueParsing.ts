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
      // Decimal digits only (OCPP 1.6 §9.1 type integer): `Number()` alone
      // would take "" as 0 and accept "0x10", "1e3" and "1.0".
      const trimmed = raw.trim();
      if (!/^[+-]?\d+$/.test(trimmed)) return PARSE_FAILED;
      const n = Number(trimmed);
      if (!Number.isSafeInteger(n)) return PARSE_FAILED;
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
  if (Array.isArray(value)) {
    const { allowed, maxItems } = key;
    return (
      (maxItems === undefined || value.length <= maxItems) &&
      (allowed === undefined || value.every((item) => allowed.includes(item)))
    );
  }
  if (typeof value === "string" && key.allowed)
    return key.allowed.includes(value);
  if (typeof value !== "number") return true;
  return (
    (key.min === undefined || value >= key.min) &&
    (key.max === undefined || value <= key.max)
  );
}
