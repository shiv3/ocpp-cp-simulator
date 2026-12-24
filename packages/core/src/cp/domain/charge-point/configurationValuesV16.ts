import { MEASURANDS_V16 } from "../connector/measurandEnum";
import { parseValue, PARSE_FAILED } from "./configurationValueParsing";
import type { ConfigurationStore } from "./ConfigurationStore";

/**
 * OCPP 1.6 §9.1 integer keys that hold an interval, a timeout, a count or an
 * energy: a negative value means nothing (§5.3 allows Rejected).
 * `LightIntensity` is a percentage (§9.1.11), hence 0..100.
 */
const INTEGER_BOUNDS: ReadonlyMap<string, { min: number; max?: number }> =
  new Map([
    ["BlinkRepeat", { min: 0 }],
    ["ConnectionTimeOut", { min: 0 }],
    ["HeartbeatInterval", { min: 0 }],
    ["LightIntensity", { min: 0, max: 100 }],
    ["MaxEnergyOnInvalidId", { min: 0 }],
    ["MeterValueSampleInterval", { min: 0 }],
    ["MinimumStatusDuration", { min: 0 }],
    ["ResetRetries", { min: 0 }],
    ["TransactionMessageAttempts", { min: 0 }],
    ["TransactionMessageRetryInterval", { min: 0 }],
  ]);

/** OCPP 1.6 §3.16.4: the keys whose items are measurands. */
const MEASURAND_LIST_KEYS = new Set([
  "MeterValuesAlignedData",
  "MeterValuesSampledData",
  "StopTxnAlignedData",
  "StopTxnSampledData",
]);

/** OCPP 1.6 §9.1.7: an optional connector index, then one of the rotations. */
const PHASE_ROTATION =
  /^(\d+\.)?(NotApplicable|Unknown|RST|RTS|SRT|STR|TRS|TSR)$/;

/**
 * Whether a 1.6 ChangeConfiguration value is one the station can take, on
 * top of the type and bounds checks of `ConfigurationStore.applyChange`
 * (shared with 2.x, which validates these values its own way):
 *
 * - the integer keys of {@link INTEGER_BOUNDS} stay within their bounds;
 * - a measurand list names only 1.6 measurands (§3.16.4: otherwise
 *   "status = Rejected"). The station reports every phase it measures for a
 *   configured measurand (§3.14.3), so a phase-qualified entry such as
 *   `Voltage.L1` is not one it supports;
 * - `ConnectorPhaseRotation` holds only the values of §9.1.7;
 * - no list has more items than its `<key>MaxLength` key (§9.1).
 *
 * Keys the store does not know, and values that do not parse, pass: the
 * store answers those (NotSupported / Rejected).
 */
export function isV16ChangeValueAcceptable(
  store: ConfigurationStore,
  key: string,
  raw: string,
): boolean {
  const entry = store.get(key);
  if (!entry) return true;
  const parsed = parseValue(entry.key, raw);
  if (parsed === PARSE_FAILED) return true;
  if (typeof parsed === "number") {
    const bounds = INTEGER_BOUNDS.get(key);
    if (!bounds) return true;
    return (
      parsed >= bounds.min && (bounds.max === undefined || parsed <= bounds.max)
    );
  }
  if (!Array.isArray(parsed)) return true;
  const max = store.getInteger(`${key}MaxLength`);
  if (max !== undefined && parsed.length > max) return false;
  if (MEASURAND_LIST_KEYS.has(key)) {
    return parsed.every((m) => MEASURANDS_V16.has(m));
  }
  if (key === "ConnectorPhaseRotation") {
    return parsed.every((r) => PHASE_ROTATION.test(r));
  }
  return true;
}
