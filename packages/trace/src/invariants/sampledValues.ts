/**
 * Reading OCPP sampled values into numbers with a unit the checks share:
 * energy in Wh, power in W, current in A, voltage in V, SoC in %.
 *
 * 1.6 `SampledValue` (§7.43): `value` is a string, `unit` defaults to Wh,
 * `measurand` defaults to Energy.Active.Import.Register and `context` to
 * Sample.Periodic. 2.0.1 `SampledValueType`: `value` is a number, the unit is
 * `unitOfMeasure.unit` (default Wh) times 10^`unitOfMeasure.multiplier`.
 */

export interface Reading {
  readonly measurand: string;
  readonly phase?: string;
  readonly location?: string;
  readonly context: string;
  /** The value in Wh, W, A, V or %, by measurand family. */
  readonly value: number;
  /**
   * Half of the last digit the value was written with, in the same unit: the
   * rounding error the wire value can carry ("15.9" A: 0.05 A).
   */
  readonly rounding: number;
}

const DEFAULT_MEASURAND = "Energy.Active.Import.Register";
const DEFAULT_CONTEXT = "Sample.Periodic";

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Scale of a unit to the family's base unit, or undefined when unknown. */
function unitScale(
  measurand: string,
  unit: string | undefined,
): number | undefined {
  const u = unit ?? "";
  if (measurand.startsWith("Energy.Active")) {
    if (u === "" || u === "Wh") return 1;
    if (u === "kWh") return 1000;
    return undefined;
  }
  if (measurand.startsWith("Power.Active") || measurand === "Power.Offered") {
    if (u === "W") return 1;
    if (u === "kW") return 1000;
    // 1.6 §7.43 defaults the unit to Wh even for power; read a missing unit as W.
    if (u === "" || u === "Wh") return 1;
    return undefined;
  }
  if (measurand.startsWith("Current."))
    return u === "" || u === "A" ? 1 : undefined;
  if (measurand === "Voltage") return u === "" || u === "V" ? 1 : undefined;
  if (measurand === "SoC") return u === "" || u === "Percent" ? 1 : undefined;
  if (measurand === "Power.Factor") return 1;
  return undefined;
}

/** Number and written precision of a wire value ("1,5" is read as 1.5). */
function parseValue(raw: unknown): { value: number; step: number } | undefined {
  let text: string;
  if (typeof raw === "number") text = String(raw);
  else if (typeof raw === "string") text = raw.trim();
  else return undefined;
  // The decimal-comma quirk (docs/concepts/meter-realism.md).
  if (!text.includes(".") && /^-?\d+,\d+$/.test(text))
    text = text.replace(",", ".");
  if (!/^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value)) return undefined;
  const mantissa = text.toLowerCase().split("e")[0];
  const decimals = mantissa.includes(".") ? mantissa.split(".")[1].length : 0;
  return { value, step: 10 ** -decimals };
}

/** The readings of one `meterValue` entry; signed or unreadable values are left out. */
export function readSampledValues(sampledValue: unknown): Reading[] {
  if (!Array.isArray(sampledValue)) return [];
  const out: Reading[] = [];
  for (const item of sampledValue) {
    const sv = asObject(item);
    if (!sv) continue;
    if (sv.format === "SignedData") continue;
    const measurand =
      typeof sv.measurand === "string" ? sv.measurand : DEFAULT_MEASURAND;
    const uom = asObject(sv.unitOfMeasure);
    const unit =
      typeof sv.unit === "string"
        ? sv.unit
        : typeof uom?.unit === "string"
          ? uom.unit
          : undefined;
    const multiplier =
      typeof uom?.multiplier === "number" && Number.isInteger(uom.multiplier)
        ? 10 ** uom.multiplier
        : 1;
    const scale = unitScale(measurand, unit);
    const parsed = parseValue(sv.value);
    if (scale === undefined || parsed === undefined) continue;
    const factor = scale * multiplier;
    out.push({
      measurand,
      ...(typeof sv.phase === "string" ? { phase: sv.phase } : {}),
      ...(typeof sv.location === "string" ? { location: sv.location } : {}),
      context: typeof sv.context === "string" ? sv.context : DEFAULT_CONTEXT,
      value: parsed.value * factor,
      rounding: (parsed.step * factor) / 2,
    });
  }
  return out;
}

/** The reading of `measurand` without a phase (the connector total). */
export function total(
  readings: readonly Reading[],
  measurand: string,
): Reading | undefined {
  return readings.find(
    (r) =>
      r.measurand === measurand &&
      r.phase === undefined &&
      r.location !== "Inlet",
  );
}

/** Readings of `measurand` per phase name (L1, L2, L3, L1-N, ...). */
export function byPhase(
  readings: readonly Reading[],
  measurand: string,
): Map<string, Reading> {
  const out = new Map<string, Reading>();
  for (const r of readings) {
    if (
      r.measurand === measurand &&
      r.phase !== undefined &&
      !out.has(r.phase)
    ) {
      out.set(r.phase, r);
    }
  }
  return out;
}
