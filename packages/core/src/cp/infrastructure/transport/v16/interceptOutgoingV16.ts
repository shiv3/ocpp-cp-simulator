import { behaviorTapOf } from "../behaviorTap";
import type { OcppMessageRequestPayload } from "../OCPPWebSocket";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import { OCPPAction } from "../../../domain/types/OcppTypes";

/**
 * The behaviors' beforeSend for one transmission. Returns the payload to
 * write when a behavior changed it (`undefined`: unchanged), or "dropped"
 * after telling the caller: nothing is queued and nothing is written, the
 * serial queue is not held up.
 */
export function interceptOutgoing(
  chargePoint: Pick<ChargePoint, "notifyOutgoingCall"> &
    Parameters<typeof behaviorTapOf>[0],
  logger: Logger,
  action: OCPPAction,
  payload: OcppMessageRequestPayload,
  onDropped?: (reason: string) => void,
): OcppMessageRequestPayload | undefined | "dropped" {
  const decision = behaviorTapOf(chargePoint).beforeSend(action, payload);
  if ("drop" in decision) {
    logger.warn(
      `Dropping ${action}: a behavior's beforeSend dropped it`,
      LogType.OCPP,
    );
    onDropped?.("dropped_by_behavior");
    // A dropped Heartbeat is a Heartbeat the CSMS never answered: the
    // idle timer still goes on, or the periodic Heartbeat would stop for good.
    if (action === OCPPAction.Heartbeat) chargePoint.notifyOutgoingCall(false);
    return "dropped";
  }
  return decision.payload as OcppMessageRequestPayload;
}
