import type { Connector } from "../connector/Connector";
import { OCPPStatus } from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";
import type { ChargePoint } from "./ChargePoint";
import { resumeAfterEvseSuspension } from "./resumeAfterEvseSuspension";

/**
 * #1693, OCPP 1.6 Part 2 §3.5: a station that is offline authorizes by itself
 * and "may" charge, so the StartTransaction.conf cannot be what starts the
 * energy: it comes after the outage. A transaction still in `Preparing` goes
 * to `Charging`, or to `SuspendedEV` for an EV that is not ready, at once. The
 * conf is applied when it is there (§4.8: a refused id then stops the
 * transaction or its energy).
 *
 * Only an authorized id charges: by the start's own authorization, by the
 * CSMS (a remote start), or by the offline rules (§3.5.4), which
 * `AuthorizeBeforeLocalStart=false` left out. Nothing happens online, and on
 * 2.x, where no conf is waited for.
 */
export function chargeWhileOffline(
  cp: Pick<
    ChargePoint,
    | "authorization"
    | "configuration"
    | "isOnline"
    | "ocppVersion"
    | "poweredOff"
    | "updateConnectorStatus"
  >,
  connector: Connector,
): void {
  const transaction = connector.transaction;
  if (
    isOcpp2Version(cp.ocppVersion) ||
    cp.poweredOff ||
    connector.status !== OCPPStatus.Preparing ||
    !transaction ||
    transaction.stopTime !== null ||
    transaction.startUnanswered !== true ||
    cp.isOnline()
  ) {
    return;
  }
  const authorized =
    transaction.startTriggerReason === "RemoteStart" ||
    cp.configuration.authorizeBeforeLocalStart() ||
    cp.authorization.decideOffline(transaction.tagId).kind === "accept";
  if (authorized) resumeAfterEvseSuspension(cp, connector);
}
