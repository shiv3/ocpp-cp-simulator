import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type { HandlerOutcome } from "../HandlerOutcome";
import type {
  ResetRequest as ResetRequestV16,
  ResetResponse as ResetResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import { defaultBehavior16 } from "./defaultBehavior";

/**
 * §5.14 Reset.req: translation only. The charger engine's `default.reset`
 * behavior answers `Accepted` and, once the response settled, stops the
 * transactions in flight and resets (`application/engine/behaviors/reset.ts`).
 */
export class ResetHandler implements CallHandler<
  ResetRequestV16,
  ResetResponseV16
> {
  handle(
    payload: ResetRequestV16,
    context: HandlerContext,
  ): ResetResponseV16 | HandlerOutcome {
    return defaultBehavior16(context.chargePoint, "Reset", payload) as
      ResetResponseV16 | HandlerOutcome;
  }
}
