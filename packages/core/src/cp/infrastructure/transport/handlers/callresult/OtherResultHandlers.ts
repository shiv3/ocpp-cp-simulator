import type {
  CallResultHandler,
  HandlerContext,
} from "../MessageHandlerRegistry";
import type {
  DataTransferResponse as DataTransferResponseV16,
  DiagnosticsStatusNotificationResponse as DiagnosticsStatusNotificationResponseV16,
  FirmwareStatusNotificationResponse as FirmwareStatusNotificationResponseV16,
  HeartbeatResponse as HeartbeatResponseV16,
  LogStatusNotificationResponse as LogStatusNotificationResponseV16,
  MeterValuesResponse as MeterValuesResponseV16,
  SecurityEventNotificationResponse as SecurityEventNotificationResponseV16,
  SignCertificateResponse as SignCertificateResponseV16,
  SignedFirmwareStatusNotificationResponse as SignedFirmwareStatusNotificationResponseV16,
  StatusNotificationResponse as StatusNotificationResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import { LogType } from "../../../../shared/Logger";

export class HeartbeatResultHandler implements CallResultHandler<HeartbeatResponseV16> {
  handle(payload: HeartbeatResponseV16, context: HandlerContext): void {
    context.logger.debug(
      `Received heartbeat response: ${payload.currentTime}`,
      LogType.HEARTBEAT,
    );
  }
}

export class MeterValuesResultHandler implements CallResultHandler<MeterValuesResponseV16> {
  /** `connectorId`: the connector the MeterValues.req was sent for. */
  constructor(private readonly connectorId?: number) {}

  handle(payload: MeterValuesResponseV16, context: HandlerContext): void {
    if (this.connectorId !== undefined) {
      const connector = context.chargePoint.getConnector(this.connectorId);
      if (connector && connector.transaction) {
        connector.patchTransaction({ meterSent: true });
      }
    }
    context.logger.debug(
      `Meter values sent successfully: ${JSON.stringify(payload)}`,
      LogType.METER_VALUE,
    );
  }
}

export class StatusNotificationResultHandler implements CallResultHandler<StatusNotificationResponseV16> {
  handle(
    payload: StatusNotificationResponseV16,
    context: HandlerContext,
  ): void {
    context.logger.debug(
      `Status notification sent successfully: ${JSON.stringify(payload)}`,
      LogType.STATUS,
    );
  }
}

export class DataTransferResultHandler implements CallResultHandler<DataTransferResponseV16> {
  handle(payload: DataTransferResponseV16, context: HandlerContext): void {
    context.logger.info(
      `Data transfer sent successfully: ${JSON.stringify(payload)}`,
      LogType.OCPP,
    );
  }
}

type EmptyConfirmationResponseV16 =
  | DiagnosticsStatusNotificationResponseV16
  | FirmwareStatusNotificationResponseV16
  | SignedFirmwareStatusNotificationResponseV16
  | SecurityEventNotificationResponseV16
  | LogStatusNotificationResponseV16;

/**
 * For CP-initiated notifications whose `.conf` is empty by spec: the CSMS
 * acknowledging it is the whole exchange, so there is nothing to handle
 * and nothing to warn about (#407).
 */
export class EmptyConfirmationResultHandler implements CallResultHandler<EmptyConfirmationResponseV16> {
  constructor(private readonly action: string) {}

  handle(
    _payload: EmptyConfirmationResponseV16,
    context: HandlerContext,
  ): void {
    context.logger.debug(`${this.action} acknowledged`, LogType.OCPP);
  }
}

/**
 * SignCertificate.conf carries a `status`, so unlike the empty confirmations
 * above it is not a plain acknowledgement (#410). Log only: the status is not
 * surfaced to `sendSignCertificate` callers.
 */
export class SignCertificateResultHandler implements CallResultHandler<SignCertificateResponseV16> {
  handle(payload: SignCertificateResponseV16, context: HandlerContext): void {
    if (payload.status === "Accepted") {
      // The CSMS is expected to follow up with CertificateSigned.req.
      context.logger.info(
        "SignCertificate accepted by the CSMS; awaiting CertificateSigned.req",
        LogType.OCPP,
      );
      return;
    }
    // Rejected, or a status outside the spec: the CSR will not be signed.
    context.logger.warn(
      `SignCertificate not accepted by the CSMS (status ${payload.status}); certificate renewal will not happen`,
      LogType.OCPP,
    );
  }
}
