// Lot 5 of the migration to ocpp-ts: what a CALL the ocpp-ts session
// correlated became, told to the station as the frame it would have read.
import type { OcppFrame } from "@open-ocpp-stack/ocpp-ts/wire";
import type { Logger } from "../../../shared/Logger";
import { withoutUndefinedMembers } from "../../../shared/withoutUndefinedMembers";
import { LogType } from "../../../shared/Logger";
import {
  OCPPAction,
  OCPPMessageType,
  type OCPPErrorCode,
} from "../../../domain/types/OcppTypes";
import type { GenerationToken, Settlement } from "../network-sim";
import type { OcppMessagePayload } from "../OCPPWebSocket";
import type { OcppWebSocketHost } from "./socketHost";
import type { SessionCallOutcome } from "./stationSession";
import {
  logReceived,
  takenByInterceptor,
  type MessageHandler,
} from "./wsNetworkSim";

/** What the station's serial queue arms for a CALL it hands the session. */
export interface SessionCallHandlers {
  /** How long the session waits for the reply once the CALL is written. */
  readonly responseMs: number;
  /** The settlement of its text in the network simulation. */
  readonly settled: (settlement: Settlement) => void;
  /** No reply within `responseMs`. */
  readonly timedOut: () => void;
  /** Its text reached the network simulation. */
  readonly handed: () => void;
}

/** The facade's CALLs and replies of the ocpp-ts session (lot 5). */
export class SessionCalls {
  constructor(private readonly host: OcppWebSocketHost) {}

  /**
   * Sends a 1.6 CALL through the ocpp-ts session, which correlates its
   * reply; `false` as `sendAction` (a stale generation, a socket not open),
   * and also when no session runs (2.x), for the caller to send it itself.
   * The reply reaches the message handler as one read from the wire.
   */
  public call(
    messageId: string,
    action: string,
    payload: unknown,
    gen: GenerationToken,
    handlers: SessionCallHandlers,
  ): boolean {
    const { host } = this;
    const session = host.session;
    if (session === null) return false;
    if (gen.gen !== host.currentGeneration.gen || !host.isConnected())
      return false;
    let settled = false;
    void session
      // As the frame carries it: JSON drops an undefined member, which the
      // SDK refuses (the station's own encoder does the same, lot 1).
      .call(messageId, action, withoutUndefinedMembers(payload), {
        responseMs: handlers.responseMs,
        onHanded: handlers.handed,
        onSettled: (settlement) => {
          settled = true;
          handlers.settled(settlement);
        },
      })
      .then((outcome) => {
        // A CALL the session ended before its text reached the network
        // simulation (a full queue, a refused submission, no session) never
        // left: the serial queue keeps custody of it, as of a failed write.
        if (!outcome.ok && !settled) {
          handlers.settled({ outcome: "write_failed" });
        }
        deliverSessionOutcome(outcome, {
          messageId,
          action,
          handler: host.messageHandler,
          logger: host.logger,
          timedOut: handlers.timedOut,
        });
      });
    return true;
  }

  /**
   * The reply to a CALL the session correlates, before the session reads
   * it: the station observes and logs it as any frame, and its interceptor
   * may take it (`true`). `frame`: the text, decoded.
   */
  public observeReply(raw: string, frame: OcppFrame): boolean {
    const { host } = this;
    host.observers.emit("frameReceived", { raw });
    logReceived(raw, host.logger);
    return takenByInterceptor(frame, {
      logger: host.logger,
      intercept: (parsed) => host.incomingInterceptor?.(parsed) ?? false,
    });
  }
}

/**
 * The answer reaches the message handler as a CALLRESULT or a CALLERROR read
 * from the wire; no answer within the response deadline is the station's
 * call timeout (`timedOut`). An answer the SDK refuses (`invalid-response`)
 * is logged with its verdict and handled as before: the station judges the
 * answers it gets itself. Anything else (not handed over, connection ended)
 * was told to the station by the settlement and the close.
 */
export function deliverSessionOutcome(
  outcome: SessionCallOutcome,
  call: {
    readonly messageId: string;
    readonly action: string;
    readonly handler: MessageHandler | null;
    readonly logger: Logger;
    readonly timedOut: () => void;
  },
): void {
  const { messageId, action, handler, logger } = call;
  const result = (payload: unknown) =>
    handler?.(
      OCPPMessageType.CALLRESULT,
      messageId,
      OCPPAction.CallResult,
      payload as OcppMessagePayload,
    );
  if (outcome.ok) {
    result(outcome.value);
    return;
  }
  const { error } = outcome;
  switch (error.kind) {
    case "remote":
      handler?.(OCPPMessageType.CALLERROR, messageId, OCPPAction.CallResult, {
        errorCode: error.code as OCPPErrorCode,
        errorDescription: error.description,
        errorDetails: (error.details ?? {}) as object,
      });
      return;
    case "invalid-response":
      logger.warn(
        `The ocpp-ts session refused the answer to ${action} (${messageId}): ${error.message}`,
        LogType.OCPP,
      );
      result(outcome.reply ?? {});
      return;
    case "outcome-unknown":
      if (
        error.reason === "response-deadline" ||
        error.reason === "total-deadline"
      ) {
        call.timedOut();
        return;
      }
      break;
  }
  logger.warn(
    `The ocpp-ts session ended ${action} (${messageId}): ${error.kind}`,
    LogType.OCPP,
  );
}
