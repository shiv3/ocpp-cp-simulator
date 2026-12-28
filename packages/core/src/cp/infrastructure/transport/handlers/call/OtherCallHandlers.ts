import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type {
  ChangeConfigurationRequest as ChangeConfigurationRequestV16,
  ChangeConfigurationResponse as ChangeConfigurationResponseV16,
  ClearCacheRequest as ClearCacheRequestV16,
  ClearCacheResponse as ClearCacheResponseV16,
  TriggerMessageRequest as TriggerMessageRequestV16,
  TriggerMessageResponse as TriggerMessageResponseV16,
  UnlockConnectorRequest as UnlockConnectorRequestV16,
  UnlockConnectorResponse as UnlockConnectorResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import {
  isHandlerOutcome,
  type HandlerOutcome,
} from "../../network-sim/ResponseEffectQueue";
import { REDACTED_VALUE } from "../../../../shared/redaction";
import { LogType } from "../../../../shared/Logger";
import { defaultBehavior16 } from "./defaultBehavior";
import { isV16ChangeValueAcceptable } from "../../../../domain/charge-point/configurationValuesV16";
import {
  diagnosticsTriggerStatus,
  firmwareTriggerStatus,
} from "./triggerStatus";
import type {
  DiagnosticsStatus,
  FirmwareStatus,
} from "../../../../domain/types/FirmwareLogStatus";

export class ChangeConfigurationHandler implements CallHandler<
  ChangeConfigurationRequestV16,
  ChangeConfigurationResponseV16
> {
  handle(
    payload: ChangeConfigurationRequestV16,
    context: HandlerContext,
  ): ChangeConfigurationResponseV16 | HandlerOutcome {
    const previousProfile =
      context.chargePoint.configuration.getInteger("SecurityProfile") ?? 0;
    // §5.3 / §3.16.4 / §9.1: a value the station cannot take changes nothing.
    const status = isV16ChangeValueAcceptable(
      context.chargePoint.configuration,
      payload.key,
      payload.value,
    )
      ? context.chargePoint.configuration.applyChange(
          payload.key,
          payload.value,
        )
      : "Rejected";
    const loggedValue = context.chargePoint.configuration.isWriteOnly(
      payload.key,
    )
      ? REDACTED_VALUE
      : payload.value;
    context.logger.info(
      `ChangeConfiguration ${payload.key}='${loggedValue}' → ${status}`,
      LogType.CONFIGURATION,
    );
    // #724 A05.FR.05-07: an accepted SecurityProfile upgrade is answered
    // first, then the station disconnects and reconnects with it.
    if (
      payload.key === "SecurityProfile" &&
      status === "Accepted" &&
      (context.chargePoint.configuration.getInteger("SecurityProfile") ?? 0) >
        previousProfile
    ) {
      const outcome: HandlerOutcome = {
        kind: "handler-outcome",
        payload: { status },
        afterResponseSettled: () =>
          context.chargePoint.switchSecurityProfile(previousProfile),
      };
      return outcome;
    }
    return { status };
  }
}

/** A `connectorId` above 0 that names no connector of the station. */
export function isUnknownConnector(
  context: HandlerContext,
  connectorId: number | undefined,
): boolean {
  return (
    connectorId !== undefined &&
    connectorId > 0 &&
    context.chargePoint.getConnector(connectorId) === undefined
  );
}

/**
 * §4.2: the message an accepted TriggerMessage asks for may go out while the
 * boot gate is Pending, so the deferred effect runs inside the gate's
 * triggered scope. A response with no effect passes through.
 */
export function sendWhileTriggered<T>(
  result: T | HandlerOutcome,
  context: HandlerContext,
): T | HandlerOutcome {
  if (!isHandlerOutcome(result)) return result;
  const send = result.afterResponseSettled;
  return {
    ...result,
    afterResponseSettled: () => context.chargePoint.runTriggered(send),
  };
}

export class TriggerMessageHandler implements CallHandler<
  TriggerMessageRequestV16,
  TriggerMessageResponseV16
> {
  handle(
    payload: TriggerMessageRequestV16,
    context: HandlerContext,
  ): TriggerMessageResponseV16 | HandlerOutcome {
    return sendWhileTriggered(this.respond(payload, context), context);
  }

  private respond(
    payload: TriggerMessageRequestV16,
    context: HandlerContext,
  ): TriggerMessageResponseV16 | HandlerOutcome {
    context.logger.info(
      `Trigger message request received: ${payload.requestedMessage}` +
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

    // OCPP 1.6J §6.51: the response is sent first (Accepted/Rejected), then
    // the CP fires the requested message after answering. The effect is
    // deferred via HandlerOutcome so the CALLRESULT goes out before the new CALL.
    // §5.17: "the Charge Point SHALL indicate whether it will send it or
    // not". StatusNotification and MeterValues need a connector, and nothing
    // would follow for one that does not exist.
    if (
      (payload.requestedMessage === "StatusNotification" ||
        payload.requestedMessage === "MeterValues") &&
      isUnknownConnector(context, payload.connectorId)
    ) {
      context.logger.warn(
        `Trigger message ${payload.requestedMessage} rejected: connector ${payload.connectorId} does not exist`,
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
        // §5.17 + §4.2: re-send BootNotification. This is permitted even
        // while the boot gate is Pending/Rejected — TriggerMessage is one
        // of the few CSMS-driven escapes from those states.
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () => context.chargePoint.boot(),
        };
        return outcome;
      }

      case "DiagnosticsStatusNotification": {
        // §4.4: Idle only when not busy uploading diagnostics.
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () =>
            context.chargePoint.sendDiagnosticsStatusNotification(
              diagnosticsTriggerStatus(context.chargePoint.engine.state)
                .status as DiagnosticsStatus,
            ),
        };
        return outcome;
      }

      case "FirmwareStatusNotification": {
        // §4.5: Idle only when not downloading or installing.
        const response = { status: "Accepted" } as const;
        const outcome: HandlerOutcome = {
          kind: "handler-outcome",
          payload: response,
          afterResponseSettled: () =>
            context.chargePoint.sendFirmwareStatusNotification(
              firmwareTriggerStatus(context.chargePoint.engine.state)
                .status as FirmwareStatus,
            ),
        };
        return outcome;
      }

      default:
        return { status: "NotImplemented" };
    }
  }
}

export class ClearCacheHandler implements CallHandler<
  ClearCacheRequestV16,
  ClearCacheResponseV16
> {
  handle(
    payload: ClearCacheRequestV16,
    context: HandlerContext,
  ): ClearCacheResponseV16 {
    context.logger.info(
      `Clear cache request received: ${JSON.stringify(payload)}`,
      LogType.OCPP,
    );
    // #452, §5.4: clear the real Authorization Cache; the status says
    // whether that worked. The cache is implemented (§9.1.2: the
    // AuthorizationCacheEnabled key exists), so errata v4.0 §3.23's
    // "not implemented → Rejected" does not apply, and clearing a disabled
    // cache succeeds as well.
    const cleared = context.chargePoint.clearAuthorizationCache();
    return { status: cleared ? "Accepted" : "Rejected" };
  }
}

/**
 * §5.18 UnlockConnector.req: translation only. The charger engine's
 * `default.unlock` behavior stops a transaction in flight (reason
 * `UnlockCommand`, §7.36) and returns the connector's configured unlock
 * response (`application/engine/behaviors/unlock.ts`).
 */
export class UnlockConnectorHandler implements CallHandler<
  UnlockConnectorRequestV16,
  UnlockConnectorResponseV16
> {
  handle(
    payload: UnlockConnectorRequestV16,
    context: HandlerContext,
  ): UnlockConnectorResponseV16 {
    return defaultBehavior16(
      context.chargePoint,
      "UnlockConnector",
      payload,
    ) as UnlockConnectorResponseV16;
  }
}
