import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type {
  ExtendedTriggerMessageRequest as ExtendedTriggerMessageRequestV16,
  ExtendedTriggerMessageResponse as ExtendedTriggerMessageResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { HandlerOutcome } from "../HandlerOutcome";
import { LogType } from "../../../../shared/Logger";
import { logTriggerStatus, signedFirmwareTriggerStatus } from "./triggerStatus";
import type {
  FirmwareStatus,
  UploadLogStatus,
} from "../../../../domain/types/FirmwareLogStatus";
import { isUnknownConnector, sendWhileTriggered } from "./OtherCallHandlers";

/**
 * §2 ExtendedTriggerMessage.req (OCPP 1.6 Security Whitepaper): a superset
 * of TriggerMessage.req (see `OtherCallHandlers.TriggerMessageHandler`)
 * covering the three Security messages plus the original Core set. Same
 * §6.51-style contract — respond Accepted/NotImplemented first, then fire
 * the requested message via a returned HandlerOutcome so the CALLRESULT is on the
 * wire before the new CALL.
 */
export class ExtendedTriggerMessageHandler implements CallHandler<
  ExtendedTriggerMessageRequestV16,
  ExtendedTriggerMessageResponseV16
> {
  handle(
    payload: ExtendedTriggerMessageRequestV16,
    context: HandlerContext,
  ): ExtendedTriggerMessageResponseV16 | HandlerOutcome {
    return sendWhileTriggered(this.respond(payload, context), context);
  }

  private respond(
    payload: ExtendedTriggerMessageRequestV16,
    context: HandlerContext,
  ): ExtendedTriggerMessageResponseV16 | HandlerOutcome {
    context.logger.info(
      `Extended trigger message request received: ${payload.requestedMessage}` +
        (payload.connectorId !== undefined
          ? ` (connectorId=${payload.connectorId})`
          : ""),
      LogType.OCPP,
    );

    // #618: a target the capability profile leaves out is not implemented.
    if (
      context.chargePoint.isTriggerTargetSupported?.(
        payload.requestedMessage,
      ) === false
    ) {
      return { status: "NotImplemented" };
    }
    // Same rule as TriggerMessage (§5.17): no connector, no message to send.
    if (
      (payload.requestedMessage === "StatusNotification" ||
        payload.requestedMessage === "MeterValues") &&
      isUnknownConnector(context, payload.connectorId)
    ) {
      context.logger.warn(
        `Extended trigger message ${payload.requestedMessage} rejected: connector ${payload.connectorId} does not exist`,
        LogType.OCPP,
      );
      return { status: "Rejected" };
    }

    switch (payload.requestedMessage) {
      case "StatusNotification": {
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () =>
            context.chargePoint.sendCurrentStatusNotification(
              payload.connectorId,
            ),
        };
        return outcome;
      }

      case "Heartbeat": {
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () => context.chargePoint.sendHeartbeat(),
        };
        return outcome;
      }

      case "MeterValues": {
        const targetConnectorId = payload.connectorId;
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          // §7.30 ReadingContext `Trigger`: "Value taken in response to a
          // TriggerMessage.req".
          afterResponseSettled: () => {
            if (targetConnectorId === undefined || targetConnectorId === 0) {
              for (const id of context.chargePoint.connectors.keys()) {
                context.chargePoint.sendMeterValue(id, "Trigger");
              }
              // The station main meter on connector 0 / EVSE 0 (#617), when it has one.
              if (context.chargePoint.mainMeter)
                context.chargePoint.sendMeterValue(0, "Trigger");
              return;
            }
            context.chargePoint.sendMeterValue(targetConnectorId, "Trigger");
          },
        };
        return outcome;
      }

      case "BootNotification": {
        // §5.17 + §4.2: permitted even while the boot gate is
        // Pending/Rejected — same escape hatch as plain TriggerMessage.
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () => context.chargePoint.boot(),
        };
        return outcome;
      }

      case "SignChargePointCertificate": {
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () => {
            context.chargePoint.sendSignCertificate().catch((err: unknown) => {
              context.logger.warn(
                `SignChargePointCertificate trigger failed: ${
                  err instanceof Error ? err.message : String(err)
                }`,
                LogType.OCPP,
              );
            });
          },
        };
        return outcome;
      }

      case "LogStatusNotification": {
        // Not currently uploading a log — Idle, mirroring the
        // DiagnosticsStatusNotification trigger contract.
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () => {
            const { status, requestId } = logTriggerStatus(
              context.chargePoint.engine.state,
            );
            context.chargePoint.sendLogStatusNotification(
              status as UploadLogStatus,
              requestId,
            );
          },
        };
        return outcome;
      }

      case "FirmwareStatusNotification": {
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () => {
            const { status, requestId } = signedFirmwareTriggerStatus(
              context.chargePoint.engine.state,
            );
            context.chargePoint.sendSignedFirmwareStatusNotification(
              status as FirmwareStatus,
              requestId,
            );
          },
        };
        return outcome;
      }

      default:
        return { status: "NotImplemented" };
    }
  }
}
