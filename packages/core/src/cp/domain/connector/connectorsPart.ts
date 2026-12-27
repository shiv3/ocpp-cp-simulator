import type { SnapshotPart } from "../../../station-kernel/snapshot";
import type { ConnectorRuntimeSnapshot } from "../persistence/ConnectorRuntimeRepository";
import type { Connector } from "./Connector";
import type { LiveConnectorState } from "./ConnectorLiveState";

/** Version of the `connectors` part of a station snapshot. */
export const CONNECTORS_PART_VERSION = 1;

/**
 * One connector in the snapshot: the runtime exactly as the `connector_runtime`
 * row stores it (status, facts, availability, scheduled availability, the
 * transaction with its history, cable, meter, SoC, the auto-start key), plus
 * the error fields, the vehicle and the progress of the metering, which a
 * restart does not keep (D3) and a snapshot does.
 * The scenario position belongs to the daemon's scenario runner, not to the
 * station, so it is not here.
 */
export interface ConnectorSnapshot extends LiveConnectorState {
  readonly runtime: Omit<ConnectorRuntimeSnapshot, "scenarioPosition">;
  readonly error: {
    readonly errorCode: string;
    readonly errorInfo: string | null;
    readonly vendorErrorCode: string | null;
  };
}

/** The connectors of a station by id, as plain JSON (dates as ISO strings). */
export function connectorsPart(connectors: Iterable<Connector>): SnapshotPart {
  const data: Record<string, ConnectorSnapshot> = {};
  for (const connector of connectors) {
    data[String(connector.id)] = JSON.parse(
      JSON.stringify({
        runtime: connector.snapshotRuntime(),
        error: {
          errorCode: connector.currentErrorCode,
          errorInfo: connector.errorInfo,
          vendorErrorCode: connector.vendorErrorCode,
        },
        ...connector.liveState.read(),
      }),
    ) as ConnectorSnapshot;
  }
  return { v: CONNECTORS_PART_VERSION, data };
}
