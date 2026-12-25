import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import { externalLimitsOf } from "../../domain/charge-point/ExternalLimitStore";
import type { Connector } from "../../domain/connector/Connector";
import type { ExternalLimitNodeData } from "./ScenarioTypes";

/**
 * The `externalLimit` node (#931): the same store `electrical.limit.set` /
 * `.clear` write, on the scenario's connector unless the node names one. A
 * request the store refuses throws (`ExternalLimitError`) and fails the run.
 */
export function applyExternalLimitNode(
  chargePoint: ChargePoint,
  connector: Connector,
  data: ExternalLimitNodeData,
): void {
  const connectorId = data.connectorId ?? connector.id;
  const store = externalLimitsOf(chargePoint);
  if (data.action === "clear") {
    store.clear(connectorId, data.source);
    return;
  }
  if (data.source === undefined) {
    throw new Error("externalLimit: set needs a source");
  }
  store.set({
    connectorId,
    source: data.source,
    ...(data.maxPowerW !== undefined ? { maxPowerW: data.maxPowerW } : {}),
    ...(data.maxCurrentA !== undefined
      ? { maxCurrentA: data.maxCurrentA }
      : {}),
    ...(data.side !== undefined ? { side: data.side } : {}),
    ...(data.ttlMs !== undefined ? { ttlMs: data.ttlMs } : {}),
    ...(data.limitSource !== undefined
      ? { limitSource: data.limitSource }
      : {}),
    ...(data.gridCritical !== undefined
      ? { gridCritical: data.gridCritical }
      : {}),
  });
}
