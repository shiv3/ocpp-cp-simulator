import type { MeteringWire } from "@ocpp-cp-simulator/contracts/events";
import type { Connector } from "./Connector";

/**
 * The status-surface view of what feeds a connector's energy register: the
 * power of the operating point (never negative: a discharge is not an import)
 * and the register at the start of the transaction. `undefined` with no
 * transaction and a register that follows the meter strategy, so an idle
 * connector carries no `metering` key at all.
 */
export function meteringOf(connector: Connector): MeteringWire | undefined {
  const transaction = connector.transaction;
  const energyFromPower = connector.meterRealism?.energyFromPower === true;
  if (!transaction && !energyFromPower) return undefined;
  return {
    powerW: importPowerW(connector),
    meterStartWh: transaction?.meterStart ?? null,
    energyFromPower,
  };
}

/** The active import power of a connector now, in watts. */
export function importPowerW(connector: Connector): number {
  return Math.max(0, connector.operatingPoint().acceptedW);
}
