import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type {
  CancelReservationRequest as CancelReservationRequestV16,
  CancelReservationResponse as CancelReservationResponseV16,
  ReserveNowRequest as ReserveNowRequestV16,
  ReserveNowResponse as ReserveNowResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import { LogType } from "../../../../shared/Logger";
import { reserveNowRefusal16 } from "../../../../application/engine/behaviors/reservation";
import { defaultBehavior16 } from "./defaultBehavior";

/**
 * ReserveNow.req: translation only. The charger engine's
 * `default.reservation` behavior decides and reserves the connector
 * (`application/engine/behaviors/reservation.ts`).
 */
export class ReserveNowHandler implements CallHandler<
  ReserveNowRequestV16,
  ReserveNowResponseV16
> {
  handle(
    payload: ReserveNowRequestV16,
    context: HandlerContext,
  ): ReserveNowResponseV16 | Promise<ReserveNowResponseV16> {
    const reserve = (): ReserveNowResponseV16 =>
      defaultBehavior16(
        context.chargePoint,
        "ReserveNow",
        payload,
      ) as ReserveNowResponseV16;
    if (!context.chargePoint.reservationAuthorizeIdTag) return reserve();
    // Opt-in (#595): the tag the reservation is for must be authorized first,
    // but not before the station's own checks: a ReserveNow it would refuse
    // anyway (unknown connector, connector 0 unsupported, no room) costs no
    // Authorize.req.
    const refusal = reserveNowRefusal16(context.chargePoint, payload);
    if (refusal) return { status: refusal } as ReserveNowResponseV16;
    return context.chargePoint
      .authorizeAndWait(payload.idTag)
      .then((status) => {
        if (status === "Accepted") return reserve();
        context.logger.warn(
          `ReserveNow rejected: idTag ${payload.idTag} was not authorized (${status})`,
          LogType.OCPP,
        );
        return { status: "Rejected" } as ReserveNowResponseV16;
      });
  }
}

/** CancelReservation.req: translation only, like {@link ReserveNowHandler}. */
export class CancelReservationHandler implements CallHandler<
  CancelReservationRequestV16,
  CancelReservationResponseV16
> {
  handle(
    payload: CancelReservationRequestV16,
    context: HandlerContext,
  ): CancelReservationResponseV16 {
    return defaultBehavior16(
      context.chargePoint,
      "CancelReservation",
      payload,
    ) as CancelReservationResponseV16;
  }
}
