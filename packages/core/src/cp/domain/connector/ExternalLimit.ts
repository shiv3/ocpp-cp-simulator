import { powerWattsForCurrent, type ElectricalSettings } from "./ChargingCurve";

/**
 * External electrical limits (#931): caps set by a party that is neither the
 * CSMS nor the hardware nor the vehicle, such as a site energy or load
 * management system. See docs/analyses/ems-lms-cosimulation-interop.md (D3,
 * D4).
 *
 * Protocol-agnostic like `OperatingPoint.ts`: nothing here imports from
 * `ocpp/` or the transport. A limit never writes a charging profile, the EV
 * settings or the configuration; it is one more independent term of
 * `resolveOperatingPoint`, and the tightest of the schedule, the charger and
 * the external cap binds.
 */

/** Which side of the charger a limit is measured on. `"grid"`: the AC input
 *  the site meter sees (the default). `"vehicle"`: the connector output. They
 *  differ only on a DC connector with a conversion efficiency below 1. */
export type ExternalLimitSide = "grid" | "vehicle";

/** One active external limit, as the resolver sees it (leases already
 *  applied: an expired limit is simply not in the term). */
export interface ExternalLimitValue {
  /** Cap in watts on {@link side}; absent: no power cap. */
  maxPowerW?: number;
  /** Cap in amperes; absent: no current cap. Converted with the connector's
   *  own voltage, phases and power factor, so a limit in A and the reported
   *  `Current.Import` cannot disagree. The simulator models the current of
   *  the connector only, so on a DC connector a current cap always applies to
   *  the DC output, whatever {@link side} says. */
  maxCurrentA?: number;
  side: ExternalLimitSide;
}

/** The external term of one resolve: every limit active now, of every
 *  source. Empty or absent: no external cap (`Infinity`). */
export interface ExternalTerm {
  limits: readonly ExternalLimitValue[];
  /** The first instant (epoch ms) one of them runs out; absent: none does. */
  until?: number;
}

/**
 * The external cap in watts on the vehicle side, `Infinity` when no limit is
 * active. The tightest limit wins (D5: sources combine by `min`, so the order
 * of writes cannot matter).
 *
 * - `maxPowerW` on the grid side is multiplied by `conversionEfficiency`: a
 *   6 kW site limit on a 95 % DC charger lets 5.7 kW reach the vehicle, and
 *   the grid input stays at 6 kW.
 * - `maxCurrentA` converts through `powerWattsForCurrent` with the same
 *   electrical model and phase count the point reports its currents with.
 */
export function externalCapWOf(
  term: ExternalTerm | undefined,
  electrical: ElectricalSettings,
  activePhases: number,
  conversionEfficiency: number,
): number {
  let capW = Infinity;
  if (!term) return capW;
  for (const limit of term.limits) {
    if (limit.maxPowerW !== undefined) {
      const w =
        limit.side === "grid"
          ? limit.maxPowerW * conversionEfficiency
          : limit.maxPowerW;
      if (w < capW) capW = w;
    }
    if (limit.maxCurrentA !== undefined) {
      const w = powerWattsForCurrent(
        limit.maxCurrentA,
        electrical,
        activePhases,
      );
      if (w < capW) capW = w;
    }
  }
  return capW;
}

/** Connector -> provider of its external term. Kept here rather than on the
 *  connector so a connector of a station that never receives a limit carries
 *  nothing and resolves exactly as before. */
const providers = new WeakMap<object, () => ExternalTerm | undefined>();

/** Let `connector` read its external limits at every resolve (`undefined`:
 *  stop). Called by the station's limit store when it is created. */
export function setExternalLimitProvider(
  connector: object,
  provider: (() => ExternalTerm | undefined) | undefined,
): void {
  if (provider) providers.set(connector, provider);
  else providers.delete(connector);
}

/** The external term of `connector` now, `undefined` when it has none. */
export function externalTermOf(connector: object): ExternalTerm | undefined {
  return providers.get(connector)?.();
}
