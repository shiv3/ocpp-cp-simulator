import type { ServerInfo } from "@ocpp-cp-simulator/contracts/index";
import { CONTROL_PLANE_CONTRACT_VERSION } from "@ocpp-cp-simulator/contracts/contractVersion";
import { appVersion } from "../appVersion";

/** Fixed for the daemon's lifetime, so built once by startServer. */
export function buildServerInfo(soap: {
  soapPublicBaseUrl: string | null;
  soapPath: string;
  tunnel: ServerInfo["soap"]["tunnel"];
  /** #458: whether a catalog URL and key are set — never the key itself. */
  vehicleCatalog?: { configured: boolean; authenticated: boolean };
  /** `--event-seq`: cp events carry a per-charge-point `seq`. */
  eventSeq?: boolean;
}): ServerInfo {
  return {
    version: appVersion(),
    contractVersion: CONTROL_PLANE_CONTRACT_VERSION,
    soap: {
      publicBaseUrl: soap.soapPublicBaseUrl,
      path: soap.soapPath,
      tunnel: soap.tunnel,
    },
    vehicleCatalog: {
      provider: "open-ev-directory",
      configured: soap.vehicleCatalog?.configured ?? false,
      authenticated: soap.vehicleCatalog?.authenticated ?? false,
    },
    // Only when on: a daemon without --event-seq answers exactly as before.
    ...(soap.eventSeq === true ? { eventSeq: true } : {}),
  };
}
