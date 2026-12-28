// OCPP 2.0.1 / 2.1 display messages (O01-O06) on the charge point's
// DisplayMessageStore. The request and report shapes of the three calls are
// the same on both versions (2.1 widens the enums and adds `messageExtra`,
// which the store keeps whole), so one handler set serves both registries.
import type {
  ClearDisplayMessageRequest as ClearDisplayMessageRequestV201,
  ClearDisplayMessageResponse as ClearDisplayMessageResponseV201,
  GetDisplayMessagesRequest as GetDisplayMessagesRequestV201,
  GetDisplayMessagesResponse as GetDisplayMessagesResponseV201,
  NotifyDisplayMessagesRequest as NotifyDisplayMessagesRequestV201,
  SetDisplayMessageRequest as SetDisplayMessageRequestV201,
  SetDisplayMessageResponse as SetDisplayMessageResponseV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { DisplayMessage } from "../../../domain/display/DisplayMessageStore";
import { LogType } from "../../../shared/Logger";
import { splitIntoParts } from "./reportParts";
import type {
  V201HandlerResult,
  V201InboundContext,
  V201InboundHandler,
} from "./inboundRegistryV201";
import { payloadGuard } from "../../../shared/ocppPayloads";

const isValidClearDisplayMessageRequestV201 = payloadGuard(
  "2.0.1",
  "ClearDisplayMessage",
  "request",
);
const isValidGetDisplayMessagesRequestV201 = payloadGuard(
  "2.0.1",
  "GetDisplayMessages",
  "request",
);
const isValidSetDisplayMessageRequestV201 = payloadGuard(
  "2.0.1",
  "SetDisplayMessage",
  "request",
);

/**
 * Messages per NotifyDisplayMessagesRequest. The specification leaves the
 * part size to the station (O03.FR.03, O04.FR.04); a small one lets a CSMS
 * see `tbc` with a handful of messages.
 */
export const DISPLAY_MESSAGES_PER_PART = 4;

type MessageInfo = NonNullable<
  NotifyDisplayMessagesRequestV201["messageInfo"]
>[number];

/**
 * O02.FR.02 for messages restored after a restart (O01.FR.10): a message of a
 * transaction that did not come back goes before the CSMS sees the store.
 */
function forgetEndedTransactions(ctx: V201InboundContext): void {
  ctx.chargePoint.displayMessages.pruneTransactions();
}

/** SetDisplayMessage (O01, O02, O06). */
export function handleSetDisplayMessageV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as SetDisplayMessageRequestV201;
  forgetEndedTransactions(ctx);
  const outcome = ctx.chargePoint.displayMessages.set(
    req.message as unknown as DisplayMessage,
  );
  const id = req.message.id;
  if (outcome.status === "Accepted") {
    const verb = outcome.replaced ? "replaced" : "set";
    const displaced = (outcome.displaced ?? []).map((m) => m.id).join(", ");
    ctx.logger.info(
      displaced
        ? `Display message ${id} ${verb}; AlwaysFront ${displaced} replaced`
        : `Display message ${id} ${verb}`,
      LogType.GENERAL,
    );
  } else {
    const why = outcome.reason ?? "";
    ctx.logger.warn(
      `SetDisplayMessage ${id}: ${outcome.status} (${why})`,
      LogType.GENERAL,
    );
  }
  return {
    response: {
      status: outcome.status,
    } satisfies SetDisplayMessageResponseV201,
  };
}

/**
 * GetDisplayMessages (O03, O04): Accepted when a message matches, then the
 * matching messages in one or more NotifyDisplayMessages with the request's
 * `requestId` and `tbc` on every part but the last (O03.FR.02-05,
 * O04.FR.03-06). Unknown when none matches or none is configured (O03.FR.06,
 * O04.FR.02, FR.07); nothing is sent then.
 */
export function handleGetDisplayMessagesV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as GetDisplayMessagesRequestV201;
  forgetEndedTransactions(ctx);
  const selected = ctx.chargePoint.displayMessages.select({
    ...(req.id !== undefined ? { ids: req.id } : {}),
    ...(req.priority !== undefined ? { priority: req.priority } : {}),
    ...(req.state !== undefined ? { state: req.state } : {}),
  });
  const first = selected[0];
  if (first === undefined) {
    return {
      response: { status: "Unknown" } satisfies GetDisplayMessagesResponseV201,
    };
  }
  const parts = splitIntoParts(
    [first, ...selected.slice(1)],
    DISPLAY_MESSAGES_PER_PART,
  );
  return {
    response: { status: "Accepted" } satisfies GetDisplayMessagesResponseV201,
    afterResult: () => {
      for (const part of parts) {
        ctx.sendCall("NotifyDisplayMessages", {
          requestId: req.requestId,
          messageInfo: part.items as unknown as [MessageInfo, ...MessageInfo[]],
          tbc: part.tbc,
        } satisfies NotifyDisplayMessagesRequestV201);
      }
    },
  };
}

/** ClearDisplayMessage (O05.FR.01, FR.02). */
export function handleClearDisplayMessageV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as ClearDisplayMessageRequestV201;
  forgetEndedTransactions(ctx);
  const cleared = ctx.chargePoint.displayMessages.clear(req.id);
  if (cleared) {
    ctx.logger.info(`Display message ${req.id} cleared`, LogType.GENERAL);
  }
  return {
    response: {
      status: cleared ? "Accepted" : "Unknown",
    } satisfies ClearDisplayMessageResponseV201,
  };
}

/** The three calls of block O, for the registry of either version. */
export const DISPLAY_MESSAGE_ENTRIES_V201: ReadonlyArray<
  readonly [string, V201InboundHandler]
> = [
  [
    "SetDisplayMessage",
    {
      validate: isValidSetDisplayMessageRequestV201,
      handle: handleSetDisplayMessageV201,
    },
  ],
  [
    "GetDisplayMessages",
    {
      validate: isValidGetDisplayMessagesRequestV201,
      handle: handleGetDisplayMessagesV201,
    },
  ],
  [
    "ClearDisplayMessage",
    {
      validate: isValidClearDisplayMessageRequestV201,
      handle: handleClearDisplayMessageV201,
    },
  ],
];
