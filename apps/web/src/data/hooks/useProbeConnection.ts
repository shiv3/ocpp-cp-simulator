import { useCallback } from "react";

import type { ConnectionProbeResult } from "@ocpp-cp-simulator/contracts/connectionProbe";
import type { ChargePointConfig } from "../../components/chargePointConfig";
import { toProbeParams } from "../../components/probeConnectionParams";
import { useDataContext } from "../providers/DataProvider";

/**
 * `cp.probe` for the Add / Edit form (#1132): a function that runs the
 * daemon's one-shot connection check with the form's current values, or
 * `undefined` when the active service cannot (Local mode: the browser has no
 * such check and none is built here).
 */
export function useProbeConnection():
  ((config: ChargePointConfig) => Promise<ConnectionProbeResult>) | undefined {
  const { mode, chargePointService } = useDataContext();
  const probe = chargePointService.probeConnection?.bind(chargePointService);
  const run = useCallback(
    (config: ChargePointConfig) => {
      if (!probe) return Promise.reject(new Error("probe unavailable"));
      return probe(toProbeParams(config));
    },
    [probe],
  );
  return mode === "remote" && probe ? run : undefined;
}
