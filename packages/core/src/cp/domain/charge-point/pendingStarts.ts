import type { Connector } from "../connector/Connector";
import type { ConnectorWrite } from "../connector/ConnectorRecord";

/**
 * The station restarts, or the EVSE does: a start that waits for its
 * authorization is forgotten, whatever the answer will be. (A lost link does
 * not do that: the offline rules answer the start.)
 */
export function cancelPendingStarts(
  connectors: Iterable<Connector>,
  writeConnector: (connectorId: number, write: ConnectorWrite) => void,
): void {
  for (const connector of connectors) {
    if (!connector.record.pendingStart) continue;
    writeConnector(connector.id, { kind: "start.pending", pendingStart: null });
  }
}
