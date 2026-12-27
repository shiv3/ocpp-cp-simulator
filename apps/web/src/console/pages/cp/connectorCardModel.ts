/*
 * What the connector card computes from its data, apart from the components
 * that draw it (kept out of the component files for Fast Refresh).
 */
import {
  EV_PRESETS,
  type EVSettings,
} from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import { resolveVehicleBehaviorConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/vehicleBehaviorPresets";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";

import { t } from "@/i18n";
import type { BatteryTone } from "./EvBattery.types";
import { curveDurationMin, curvePeakKw, type PowerPoint } from "./powerCurve";

/** What ends the session on the vehicle's side, for the battery. */
export interface ChargeTarget {
  /** The SoC it comes down to; null when that cannot be said. */
  soc: number | null;
  /** The energy the driver asked for, when that is what ends it. */
  energyKwh?: number;
  reached: boolean;
  /** Energy still to charge until then, in kWh; null without a SoC. */
  remainingKwh: number | null;
}

/**
 * The target that applies: the SoC of the vehicle behavior's intent, else the
 * EV settings' target SoC, or the energy the intent asks for when that is
 * delivered first (`objectiveOf` of the vehicle model: the first one met ends
 * the demand). `addedKwh` is null without a transaction: an energy asked for
 * then has no place on the battery.
 */
export function chargeTarget(
  ev: EVSettings,
  soc: number | null,
  addedKwh: number | null,
): ChargeTarget {
  const intent = resolveVehicleBehaviorConfig(ev.vehicleBehavior)?.intent;
  const targetSoc = intent?.targetSoc ?? ev.targetSoc;
  const capacity = ev.batteryCapacityKwh;
  const bySoc: ChargeTarget = {
    soc: targetSoc,
    reached: soc != null && soc >= targetSoc,
    remainingKwh:
      soc == null ? null : (Math.max(0, targetSoc - soc) / 100) * capacity,
  };
  if (intent?.requestedEnergyWh === undefined) return bySoc;
  const energyKwh = intent.requestedEnergyWh / 1000;
  if (addedKwh === null) {
    return { soc: null, energyKwh, reached: false, remainingKwh: null };
  }
  const remainingKwh = Math.max(0, energyKwh - addedKwh);
  if (bySoc.remainingKwh !== null && bySoc.remainingKwh < remainingKwh) {
    return bySoc;
  }
  return {
    soc:
      soc != null && capacity > 0
        ? Math.min(100, soc + (remainingKwh / capacity) * 100)
        : null,
    energyKwh,
    reached: remainingKwh === 0,
    remainingKwh,
  };
}

/** Fill colour by state: a fault wins, then a reached target, then charging. */
export function batteryTone(
  status: OCPPStatus,
  targetReached: boolean,
): BatteryTone {
  if (status === OCPPStatus.Faulted) return "faulted";
  if (targetReached) return "full";
  if (status === OCPPStatus.Charging) return "charging";
  return "idle";
}

/** The vehicle's name: the settings' model, else the preset whose battery
 *  and power match, else "Custom EV". */
export function evDisplayName(ev: EVSettings): string {
  if (ev.modelName && ev.modelName !== "Custom") return ev.modelName;
  const preset = Object.entries(EV_PRESETS).find(
    ([name, values]) =>
      name !== "Custom" &&
      values.batteryCapacityKwh === ev.batteryCapacityKwh &&
      values.maxChargingPowerKw === ev.maxChargingPowerKw,
  );
  return preset?.[0] ?? t("cp.connector.customEv");
}

/** The chart's viewBox and plot margins, in SVG units. */
export const CURVE_VIEW = {
  width: 640,
  height: 220,
  left: 44,
  right: 12,
  top: 14,
  bottom: 28,
} as const;

function niceStep(x: number): number {
  const base = 10 ** Math.floor(Math.log10(Math.max(x, 1e-9)));
  for (const m of [1, 1.5, 2, 2.5, 3, 5, 10]) {
    if (m * base >= x) return m * base;
  }
  return 10 * base;
}

/** Axis ends: four time ticks over the curve, three power ticks over the
 *  higher of the cap and the peak. */
export function curveScale(
  points: readonly PowerPoint[],
  capKw: number,
): { xMax: number; yMax: number } {
  const xStep = niceStep(Math.max(curveDurationMin(points), 4) / 4);
  const yStep = niceStep((Math.max(capKw, curvePeakKw(points), 1) * 1.05) / 3);
  return { xMax: xStep * 4, yMax: yStep * 3 };
}
