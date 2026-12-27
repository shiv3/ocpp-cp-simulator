import type { SimClock } from "../../../shared/clock";
import {
  BootGate,
  type BootGateStatus,
} from "../../../application/state/machines/BootGate";

/**
 * The 2.x boot gate (#1338): the answer to the last BootNotification decides
 * what the station may send and how it answers the CSMS.
 *
 * - Pending (B02.FR.02): only BootNotification and what a TriggerMessage,
 *   GetBaseReport or GetReport asked for (a CALL made inside
 *   {@link BootGate.runTriggered}).
 * - Rejected (B01.FR.08, B03.FR.02): only BootNotification, also once the
 *   retry interval has passed (B03.FR.07: the CSMS answers anything else
 *   with SecurityError); every CSMS CALL is refused with SecurityError
 *   (B03.FR.08). The 1.6 gate stays silent instead (§4.2).
 * - Before the first answer (Idle: from a start, reset or power restore until
 *   the boot is answered, B01.FR.08) only BootNotification. What a CALL
 *   dropped here becomes is the transport's business: TransactionEvents and
 *   the critical security events are queued and go out after the Accepted
 *   answer. `sendBeforeBootAnswer` (the station that does not wait) holds
 *   nothing back in Idle.
 */
export class BootGateV201 extends BootGate {
  constructor(
    clock?: SimClock,
    private readonly sendsBeforeAnswer: () => boolean = () => false,
  ) {
    super(clock);
  }

  /** A start, reset or power restore armed the wait for the first answer
   *  (`set({ status: "Idle" })`); a gate nobody armed holds nothing back. */
  private awaitingFirstAnswer = false;

  override set(status: BootGateStatus): void {
    this.awaitingFirstAnswer = status.status === "Idle";
    super.set(status);
  }

  override isCallAllowed(action: string): boolean {
    if (action === "BootNotification") return true;
    switch (this.status.status) {
      case "Pending":
        return this.triggered;
      case "Rejected":
        return false;
      case "Idle":
        return !this.awaitingFirstAnswer || this.sendsBeforeAnswer();
      default:
        return true;
    }
  }

  /** B03.FR.08: the CALLERROR every CSMS CALL gets while Rejected. */
  inboundRefusal():
    | { readonly errorCode: string; readonly errorDescription: string }
    | undefined {
    return this.status.status === "Rejected"
      ? {
          errorCode: "SecurityError",
          errorDescription:
            "BootNotification was Rejected (OCPP 2.0.1 B03.FR.08)",
        }
      : undefined;
  }
}
