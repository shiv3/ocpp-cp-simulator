/**
 * The battery side of the vehicle model (#835, moved from core's
 * `ChargingCurve.ts`, #301 / #327): the piecewise-linear acceptance curve and
 * what follows from it. One implementation: the simulator's operating point
 * imports these, it keeps no copy of its own. No imports, no clock.
 */

/** A point on the piecewise-linear charging curve. */
export interface ChargingCurvePoint {
  /** State of charge this point applies at, 0-100. */
  socPercent: number;
  /** Fraction of `maxChargingPowerKw` accepted there, 0-1. */
  powerFraction: number;
}

/**
 * Sort a curve by SoC and drop points that cannot be interpolated.
 *
 * Done once, at the boundary, so every evaluation can assume a monotone x-axis
 * rather than re-sorting per sample.
 *
 * Takes `unknown` deliberately: a host's settings can arrive from untrusted
 * JSON (in the simulator: `set_ev_settings`, a hand-written scenario file or a
 * browser import), so a value that is not an array, or an array of nulls,
 * strings or objects missing `socPercent`, reaches this function. Every such
 * value is **discarded**, exactly like a point that fails the range checks;
 * none of them throws. An empty result is flat acceptance at the maximum
 * power, the same as no curve at all.
 */
export function normalizeChargingCurve(points: unknown): ChargingCurvePoint[] {
  if (!Array.isArray(points)) return [];
  return points
    .filter(isChargingCurvePoint)
    .sort((a, b) => a.socPercent - b.socPercent);
}

/** A curve entry we can interpolate: an object with two in-range numbers. */
function isChargingCurvePoint(value: unknown): value is ChargingCurvePoint {
  if (typeof value !== "object" || value === null) return false;
  const { socPercent, powerFraction } = value as Record<string, unknown>;
  return (
    typeof socPercent === "number" &&
    typeof powerFraction === "number" &&
    Number.isFinite(socPercent) &&
    Number.isFinite(powerFraction) &&
    socPercent >= 0 &&
    socPercent <= 100 &&
    powerFraction >= 0 &&
    powerFraction <= 1
  );
}

/**
 * The fraction of maximum power the battery accepts at this SoC.
 *
 * Piecewise-linear between the given points, clamped to the first and last —
 * a curve that starts at 20% says nothing about 10%, and extrapolating there
 * would invent a number rather than admit the curve does not cover it.
 *
 * A curve may repeat a SoC to step: at a SoC the curve names more than once,
 * the **last** point at that SoC is the answer, so the value after the step is
 * what a battery sitting exactly on it sees.
 *
 * Returns 1 for an empty curve, which is the historical flat behaviour.
 */
export function powerFractionAtSoc(
  curve: readonly ChargingCurvePoint[],
  socPercent: number,
): number {
  if (curve.length === 0) return 1;
  const soc = Number.isFinite(socPercent) ? socPercent : 0;

  // An exact hit on a SoC the curve names: the last point at that SoC wins.
  // This is what makes a step work. For 0/1.0, 50/1.0, 50/0.0, 100/0.0,
  // evaluating exactly 50 has to give 0.0 — the value after the step — but
  // interpolation reaches the *first* 50 point first, where t = 1 lands on
  // 1.0, so a battery pinned exactly at the step stayed at full power instead
  // of pausing (#301). Duplicates are not coalesced at normalization because
  // both points carry meaning: the earlier one ends the ramp into the step,
  // the later one begins the run after it.
  for (let i = curve.length - 1; i >= 0; i--) {
    const point = curve[i]!;
    if (point.socPercent === soc) return point.powerFraction;
    if (point.socPercent < soc) break;
  }

  const first = curve[0]!;
  const last = curve[curve.length - 1]!;
  if (soc <= first.socPercent) return first.powerFraction;
  if (soc >= last.socPercent) return last.powerFraction;

  for (let i = 1; i < curve.length; i++) {
    const lo = curve[i - 1]!;
    const hi = curve[i]!;
    if (soc > hi.socPercent) continue;
    const span = hi.socPercent - lo.socPercent;
    // Unreachable for an exact match, which the scan above already answered;
    // kept so an interpolation step can never divide by zero.
    if (span <= 0) return hi.powerFraction;
    const t = (soc - lo.socPercent) / span;
    return lo.powerFraction + t * (hi.powerFraction - lo.powerFraction);
  }
  return last.powerFraction;
}

/**
 * What the battery accepts at `socPercent` (W): the vehicle ceiling scaled by
 * the curve, the same rule the simulator's operating point applies (a curve is
 * a fraction of a known ceiling; without one there is no wattage). `Infinity`
 * when the ceiling is unknown.
 */
export function acceptedPowerW(
  maxPowerW: number | undefined,
  curve: readonly ChargingCurvePoint[] | undefined,
  socPercent: number,
): number {
  if (maxPowerW === undefined || !Number.isFinite(maxPowerW)) return Infinity;
  return curve && curve.length > 0
    ? maxPowerW * powerFractionAtSoc(curve, socPercent)
    : maxPowerW;
}

/** Inputs of {@link estimateChargeDurationMs}. */
export interface ChargeDurationInput {
  /** The vehicle ceiling the curve is a fraction of (W). */
  readonly maxPowerW: number;
  /** Usable battery capacity (Wh). */
  readonly batteryCapacityWh: number;
  /** The acceptance curve; absent or empty is flat. */
  readonly curve?: readonly ChargingCurvePoint[];
  /** The power the supply is expected to give (W); `Infinity` when the
   *  vehicle's own acceptance is the only bound. */
  readonly supplyPowerW: number;
  readonly fromSoc: number;
  readonly toSoc: number;
}

/**
 * How long charging from `fromSoc` to `toSoc` takes (ms) when the power is
 * `min(supply, ceiling x curve(SoC))` all the way: the exact integral of
 * `C / 100 / P(s) ds` over the piecewise-linear curve, not a time-stepped
 * simulation. A flat stretch takes `E / P`; a stretch where the power moves
 * linearly from `p0` to `p1` takes `C / 100 x (s1 - s0) / (p1 - p0) x ln(p1 / p0)`.
 *
 * `Infinity` when the power reaches 0 inside the range (the battery stops
 * accepting before the target), 0 when `toSoc <= fromSoc`. An estimate the
 * vehicle plans with: what is delivered is still the host's operating point.
 */
export function estimateChargeDurationMs(input: ChargeDurationInput): number {
  const { maxPowerW, batteryCapacityWh, supplyPowerW } = input;
  const from = clampSoc(input.fromSoc);
  const to = clampSoc(input.toSoc);
  if (!(to > from)) return 0;
  if (!(maxPowerW > 0) || !(batteryCapacityWh > 0) || !(supplyPowerW > 0)) {
    return Infinity;
  }
  const curve = input.curve ?? [];
  // Breakpoints: the curve's own points, then every SoC where the curve
  // crosses the supply cap, so each stretch is either flat or linear.
  const xs = new Set<number>([from, to]);
  for (const point of curve) {
    if (point.socPercent > from && point.socPercent < to) {
      xs.add(point.socPercent);
    }
  }
  const sorted = [...xs].sort((a, b) => a - b);
  const cuts = new Set<number>(sorted);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!;
    const b = sorted[i]!;
    const pa = rightValue(curve, maxPowerW, a);
    const pb = leftValue(curve, maxPowerW, b);
    if ((pa - supplyPowerW) * (pb - supplyPowerW) < 0) {
      cuts.add(a + ((supplyPowerW - pa) / (pb - pa)) * (b - a));
    }
  }
  const stops = [...cuts].sort((a, b) => a - b);
  const whPerSoc = batteryCapacityWh / 100;
  let hours = 0;
  for (let i = 1; i < stops.length; i++) {
    const s0 = stops[i - 1]!;
    const s1 = stops[i]!;
    // The value just inside the stretch on both ends, so a step in the curve
    // at a breakpoint belongs to the side it applies to.
    const p0 = Math.min(supplyPowerW, rightValue(curve, maxPowerW, s0));
    const p1 = Math.min(supplyPowerW, leftValue(curve, maxPowerW, s1));
    if (p0 <= 0 || p1 <= 0) return Infinity;
    const energyWh = whPerSoc * (s1 - s0);
    hours +=
      p0 === p1 ? energyWh / p0 : (energyWh * Math.log(p1 / p0)) / (p1 - p0);
  }
  return hours * 3_600_000;
}

function clampSoc(soc: number): number {
  return Number.isFinite(soc) ? Math.min(100, Math.max(0, soc)) : 0;
}

/** The curve's power just above `soc` (the last point at a repeated SoC). */
function rightValue(
  curve: readonly ChargingCurvePoint[],
  maxPowerW: number,
  soc: number,
): number {
  return acceptedPowerW(maxPowerW, curve, soc);
}

/** The curve's power just below `soc` (the first point at a repeated SoC). */
function leftValue(
  curve: readonly ChargingCurvePoint[],
  maxPowerW: number,
  soc: number,
): number {
  const first = curve.find((p) => p.socPercent === soc);
  return first !== undefined
    ? maxPowerW * first.powerFraction
    : acceptedPowerW(maxPowerW, curve, soc);
}
