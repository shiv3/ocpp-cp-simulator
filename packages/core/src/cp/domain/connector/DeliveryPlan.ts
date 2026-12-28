import type { DemandOutlook } from "@ocpp-cp-simulator/vehicle/outlook";
import { resolveSocForCurve } from "./ChargingCurve";
import { hasTimeOfItsOwn } from "./MeterRealism";
import {
  acceptedPowerW,
  deliveryTermsOf,
  powerCeilingW,
  exportPowerW,
  type OperatingPointInputs,
} from "./OperatingPoint";

/** The two quantities of a session that its own energy moves. */
export interface SessionEnergy {
  readonly registerWh: number;
  readonly soc: number | null;
}

/**
 * Everything the power of a connector depends on, taken at one instant, for as
 * long as it holds: until the clock itself changes one of the inputs
 * ({@link until}) or somebody else does (the owner then takes a new plan).
 * Within that span the power is a function of the instant and of the energy
 * delivered so far, so any number of seconds can be computed afterwards, each
 * with the same result as if it had been computed when it passed.
 */
export interface DeliveryPlan {
  /** The first instant (epoch ms) this plan no longer speaks for. */
  readonly until: number;
  /** The most {@link acceptedW} can return before {@link until}. */
  readonly ceilingW: number;
  /** `OperatingPoint.acceptedW` at `at`, with the session at `energy`. */
  acceptedW(at: number, energy: SessionEnergy): number;
  /** Whether {@link exportW} can be above 0 before {@link until}. */
  readonly mayExport: boolean;
  /** `OperatingPoint.exportW` with the session at `energy`. */
  exportW(energy: SessionEnergy): number;
}

export interface DeliveryPlanInputs {
  /** The inputs of the operating point at the instant the plan is made. */
  readonly point: Omit<OperatingPointInputs, "soc" | "demand">;
  /** When a charging profile or an external limit changes by itself. */
  readonly limitsUntil: number;
  /** What the vehicle asks for; absent when it asks for all it can take. */
  readonly demand?: DemandOutlook;
  /** The energy of the session at a register reading, as the vehicle sees it. */
  deliveredWh(registerWh: number): number;
  /** The state of charge the vehicle goes by; see
   *  `ConnectorEnergy.effectiveSocPercent`. */
  effectiveSoc(energy: SessionEnergy): number | null;
}

export function deliveryPlanOf(inputs: DeliveryPlanInputs): DeliveryPlan {
  const { point, demand, limitsUntil } = inputs;
  const until = Math.min(limitsUntil, demand?.until ?? Infinity);
  const terms = deliveryTermsOf(point);
  const { export: forced, bidirectional } = point.meter.realism ?? {};
  // A discharge ends at the vehicle's SoC floor, so it is asked every second.
  const mayExport =
    point.charging &&
    ((forced?.powerW ?? 0) > 0 ||
      (bidirectional !== undefined &&
        (point.schedule.v2x?.dischargeRequestW ?? 0) > 0));
  const exportW = (energy: SessionEnergy): number =>
    mayExport ? exportPowerW({ ...point, soc: energy.soc }, terms) : 0;
  if (!point.charging || (forced?.powerW ?? 0) > 0) {
    return { until, ceilingW: 0, acceptedW: () => 0, mayExport, exportW };
  }

  const demandW = demand?.requestedW ?? Infinity;
  const { endsAtWh, endsAtSoc } = demand ?? {};
  const asksAt = (energy: SessionEnergy): number => {
    if (
      endsAtWh !== undefined &&
      inputs.deliveredWh(energy.registerWh) >= endsAtWh
    ) {
      return 0;
    }
    if (endsAtSoc !== undefined) {
      const soc = inputs.effectiveSoc(energy);
      if (soc !== null && soc >= endsAtSoc) return 0;
    }
    return demandW;
  };
  const initialSoc = point.session.initialSoc;
  // Fluctuation and ramp-up give every second terms of its own.
  const termsAt = hasTimeOfItsOwn(point.meter.realism)
    ? (at: number) => deliveryTermsOf({ ...point, at })
    : () => terms;
  return {
    until,
    // Neither a ramp nor a fluctuation carries the power past the nominal
    // bound, so the sag of this very instant must not lower the ceiling.
    ceilingW: powerCeilingW({ ...terms, lineBoundW: terms.boundW }, demandW),
    acceptedW: (at, energy) =>
      exportW(energy) > 0
        ? 0
        : acceptedPowerW(
            termsAt(at),
            resolveSocForCurve(energy.soc, initialSoc, undefined),
            asksAt(energy),
          ),
    mayExport,
    exportW,
  };
}
