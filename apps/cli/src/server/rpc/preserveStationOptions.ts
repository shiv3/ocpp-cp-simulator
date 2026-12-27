import type { ChargePointInitOptions } from "../../types";

/**
 * `cp.update` without one of these station options keeps the stored value:
 * the simulator's wire quirks and the reconnect boot rule.
 */
export function preserveStationOptions(
  merged: Record<string, unknown>,
  init: ChargePointInitOptions,
): void {
  for (const key of [
    "txUpdatedMeterValues",
    "reservationAuthorizeIdTag",
    "meterValueDecimalSeparator", // #1133
    "emptyMeterValues", // #1134
    "bootOnReconnect",
  ] as const) {
    const value = init[key];
    if (
      value !== undefined &&
      !Object.prototype.hasOwnProperty.call(merged, key)
    ) {
      merged[key] = value;
    }
  }
}
