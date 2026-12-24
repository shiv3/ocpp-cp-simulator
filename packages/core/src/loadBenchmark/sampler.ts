import type { Connector } from "../cp/domain/connector/Connector";
import type { LoadSample } from "./types";

/** What the sampler reads of a charge point; a `ChargePoint` satisfies it. */
export interface SampledStation {
  readonly id: string;
  getConnector(connectorId: number): Connector | undefined | null;
}

/**
 * One timestamped reading of one connector from its operating point, the same
 * record the energy register and MeterValues read. `atSeconds` is the run's
 * own time (the caller subtracts the run start from its clock), so the sample
 * does not depend on the wall clock.
 */
export function sampleConnector(
  station: SampledStation,
  connectorId: number,
  atSeconds: number,
): LoadSample {
  const connector = station.getConnector(connectorId);
  if (!connector) throw new Error(`no connector ${connectorId}`);
  const point = connector.operatingPoint();
  const finite = (w: number): number => (Number.isFinite(w) ? w : 0);
  return {
    atSeconds,
    cpId: station.id,
    connectorId,
    offeredW: finite(point.offeredW),
    actualW: finite(point.acceptedW),
    actualCurrentA: finite(point.currentA),
    phases: point.activePhases >= 3 ? 3 : 1,
    inTransaction: connector.hasRunningTransaction,
  };
}
