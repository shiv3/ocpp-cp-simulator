import type { MonitoringBase, MonitoringStore } from "./MonitoringStore";
import type { VariableMonitor } from "./VariableMonitor";

/**
 * The operator's read-only view of a station's variable monitoring
 * (OCPP 2.x block N): what `GetMonitoringReport` would list, plus the level
 * and base `SetMonitoringLevel` / `SetMonitoringBase` set. It reads the one
 * {@link MonitoringStore}; nothing here is a second copy of the state.
 */
export interface VariableMonitoringSnapshot {
  /** False on a 1.6 station: OCPP 1.6 has no variable monitoring. */
  readonly supported: boolean;
  /** Monitoring level, 0 to 9: events above it are not reported (N04–N06). */
  readonly level: number;
  /** The base the station last applied (`SetMonitoringBase`, N03). */
  readonly base: MonitoringBase;
  /** Every installed monitor, by increasing id. */
  readonly monitors: readonly VariableMonitor[];
}

export function readVariableMonitoring(
  store: MonitoringStore,
  supported: boolean,
): VariableMonitoringSnapshot {
  if (!supported) {
    return {
      supported,
      level: store.monitoringLevel,
      base: "All",
      monitors: [],
    };
  }
  return {
    supported,
    level: store.monitoringLevel,
    base: store.activeMonitoringBase,
    monitors: [...store.list()].sort((a, b) => a.id - b.id),
  };
}
