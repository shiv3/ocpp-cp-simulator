import type { StationSummary } from "@ocpp-cp-simulator/contracts/index";
import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import { emptyConnectorSnapshot } from "@ocpp-cp-simulator/client/remote/snapshotMapping";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type { CpListRow } from "./cpListFilters";

/** The row of a charge point from its registry entry (configuration, labels)
 *  and its summary (live state). */
export function summaryRow(
  cp: ChargePointSnapshot,
  summary: StationSummary,
): CpListRow {
  const status = summary.status as OCPPStatus;
  const connectors = summary.connectors
    .map(({ run, ...live }) => ({
      ...emptyConnectorSnapshot(live.id),
      ...live,
      status: live.status as OCPPStatus,
      hasRun: run !== undefined,
      runState: run?.state,
      runName: run?.name,
      waitingExpectation: run?.waitingFor,
    }))
    .sort((a, b) => a.id - b.id);
  return {
    cp: {
      ...cp,
      status,
      error: summary.error,
      heartbeat: summary.heartbeat,
      connectors,
    },
    ocppVersion: cp.config?.ocppVersion,
    connected: summary.connected || status !== OCPPStatus.Unavailable,
    connectors,
  };
}
