import type { RemoteConnectionState } from "@ocpp-cp-simulator/client/remote/RemoteChargePointService";

/** A service that reports connection changes (the remote service does). */
export interface ConnectionAwareService {
  onConnectionChange(
    handler: (state: RemoteConnectionState) => void,
  ): () => void;
}

export function isConnectionAwareService(
  service: unknown,
): service is ConnectionAwareService {
  return (
    typeof service === "object" &&
    service !== null &&
    "onConnectionChange" in service &&
    typeof (service as { onConnectionChange?: unknown }).onConnectionChange ===
      "function"
  );
}

/** A service that also reports its current connection state. */
export interface ConnectionStateService extends ConnectionAwareService {
  getConnectionState(): RemoteConnectionState;
}

export function isConnectionStateService(
  service: unknown,
): service is ConnectionStateService {
  return (
    isConnectionAwareService(service) &&
    "getConnectionState" in service &&
    typeof (service as { getConnectionState?: unknown }).getConnectionState ===
      "function"
  );
}
