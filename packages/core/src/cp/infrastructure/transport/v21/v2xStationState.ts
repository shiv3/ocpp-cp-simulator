import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import {
  DER_CONTROL_TYPES,
  DerControlStore,
  type DerControlType,
} from "../../../domain/der/DerControlStore";
import { StationState } from "../../../domain/services/StationState";
import { putAllowedEnergyTransfer } from "../../../../station-kernel/v2x";
import type { BidirectionalCapability } from "../../../domain/v2x/V2xSchedule";

type Station = Pick<ChargePoint, "connectors" | "timers">;

/** The discharge side of `connector`, `undefined` for one that only charges. */
export function bidirectionalOf(
  connector: Pick<Connector, "meterRealism">,
): BidirectionalCapability | undefined {
  return connector.meterRealism?.bidirectional;
}

/** Whether any connector of the station is bidirectional: the opt-in that
 *  switches the 2.1 V2X and DER handlers from their fixed refusals. */
export function isBidirectionalStation(
  // Absent in a context built without a station (unit tests).
  chargePoint: Station | undefined,
): boolean {
  for (const connector of chargePoint?.connectors?.values() ?? []) {
    if (bidirectionalOf(connector)) return true;
  }
  return false;
}

function supportedDerControls(chargePoint: Station): DerControlType[] {
  const named = new Set<string>();
  for (const connector of chargePoint.connectors.values()) {
    for (const type of bidirectionalOf(connector)?.derControls ?? []) {
      named.add(type);
    }
  }
  return DER_CONTROL_TYPES.filter((type) => named.has(type));
}

/**
 * The station's DER controls (#1159, block R), a window onto the
 * `derControls` slice of its state; `null` when no connector names a DER
 * control type, in which case the station answers as before the feature.
 */
export function derControlsOf(
  chargePoint: Station | undefined,
): DerControlStore | null {
  if (!chargePoint?.connectors) return null;
  const supported = supportedDerControls(chargePoint);
  if (supported.length === 0) return null;
  return new DerControlStore(
    supported,
    chargePoint.timers?.station ?? new StationState(),
  );
}

/** Keep the energy transfer modes the CSMS allows for `transactionId` (Q02):
 *  the `allowedEnergyTransfer` slice of the station's state. */
export function allowEnergyTransfer(
  chargePoint: Station,
  transactionId: string,
  modes: readonly string[],
): void {
  const state = chargePoint.timers?.station;
  state?.put(
    "allowedEnergyTransfer",
    putAllowedEnergyTransfer(
      state.get("allowedEnergyTransfer"),
      transactionId,
      modes,
    ),
  );
}
