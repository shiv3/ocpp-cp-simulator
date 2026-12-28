import type { OCPPStatus } from "../types/OcppTypes";
import { toV2ConnectorStatus } from "./runtimeValueKeys";

/**
 * The status the CSMS last *answered* for each connector (0 = the charge
 * point) since the last boot (#702). A StatusNotification still in flight when
 * the link closed is not in it, so a resume sends that one again (B04.FR.02).
 */
export class AcknowledgedStatuses {
  private readonly byConnector = new Map<number, OCPPStatus>();

  /** The CSMS answered a StatusNotification. */
  note(connectorId: number, status: OCPPStatus): void {
    this.byConnector.set(connectorId, status);
  }

  /** Does the CSMS know this status? Compared as the 2.x wire carries it
   *  (Preparing and Charging are both `Occupied`): it knows nothing else. */
  includes(connectorId: number, status: OCPPStatus): boolean {
    const known = this.byConnector.get(connectorId);
    return (
      known !== undefined &&
      toV2ConnectorStatus(known) === toV2ConnectorStatus(status)
    );
  }

  /** Does the CSMS know exactly this status? 1.6 has no `Occupied`: a
   *  Preparing connector that starts Charging is a change (§4.9). */
  includesExactly(connectorId: number, status: OCPPStatus): boolean {
    return this.byConnector.get(connectorId) === status;
  }

  all(): [number, OCPPStatus][] {
    return [...this.byConnector];
  }

  /** A boot: every status is reported anew. */
  clear(): void {
    this.byConnector.clear();
  }
}
