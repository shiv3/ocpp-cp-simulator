// OCPP 1.6 firmware, log and diagnostics status notifications of
// OCPPMessageHandler: the station event, turned into its CALL (M10).
import type {
  DiagnosticsStatusNotificationRequest as DiagnosticsStatusNotificationRequestV16,
  LogStatusNotificationRequest as LogStatusNotificationRequestV16,
  SignedFirmwareStatusNotificationRequest as SignedFirmwareStatusNotificationRequestV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { StatusReport } from "../../../domain/transport/StationEvent";
import type {
  DiagnosticsStatus,
  FirmwareStatus,
  UploadLogStatus,
} from "../../../domain/types/FirmwareLogStatus";
import { OCPPAction } from "../../../domain/types/OcppTypes";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import type { SerialCallQueueV16 } from "./serialCallQueueV16";

/** What the status reports need from the 1.6 handler. */
export interface StatusReportsV16Context {
  readonly logger: Logger;
  readonly delivery: Pick<SerialCallQueueV16, "sendRequest">;
  readonly generateMessageId: () => string;
}

export class StatusReportsV16 {
  private readonly logger: Logger;
  private readonly delivery: StatusReportsV16Context["delivery"];
  private readonly generateMessageId: () => string;

  constructor(context: StatusReportsV16Context) {
    this.logger = context.logger;
    this.delivery = context.delivery;
    this.generateMessageId = context.generateMessageId;
  }

  public publish(event: StatusReport): void {
    switch (event.kind) {
      case "diagnosticsStatus":
        this.diagnostics(event.status);
        return;
      case "firmwareStatus":
        this.firmware(event.status, event.requestId);
        return;
      case "logStatus":
        this.log(event.status, event.requestId);
        return;
      case "signedFirmwareStatus":
        this.signedFirmware(event.status, event.requestId);
        return;
    }
  }

  /**
   * §4.4 DiagnosticsStatusNotification.req. `Idle` is sent only in
   * response to TriggerMessage when no upload is in progress; other
   * statuses (Uploading/Uploaded/UploadFailed) fire from GetDiagnostics
   * progression.
   */
  private diagnostics(status: DiagnosticsStatus): void {
    const messageId = this.generateMessageId();
    const payload: DiagnosticsStatusNotificationRequestV16 = { status };
    this.delivery.sendRequest(
      OCPPAction.DiagnosticsStatusNotification,
      messageId,
      payload,
    );
  }

  /**
   * §4.5 FirmwareStatusNotification.req. Same semantics as
   * DiagnosticsStatusNotification — `Idle` only in response to
   * TriggerMessage; other statuses (Downloading/Downloaded/Installing/
   * Installed/...) fire from UpdateFirmware progression.
   */
  private firmware(status: FirmwareStatus, requestId?: number): void {
    // 1.6 §6.24 FirmwareStatusNotification.req has no requestId (only the
    // Whitepaper's Signed variant does), and its status set is the first
    // seven of 2.0.1's. Anything wider is sent as given: the codec's
    // outgoing check warns, and a CSMS that rejects it is the honest
    // answer for a 2.0.1-only status on a 1.6 wire (#345).
    if (requestId !== undefined) {
      this.logger.debug(
        `FirmwareStatusNotification carries no requestId on OCPP 1.6; dropping requestId=${requestId}`,
        LogType.OCPP,
      );
    }
    const messageId = this.generateMessageId();
    const payload = { status };
    this.delivery.sendRequest(
      OCPPAction.FirmwareStatusNotification,
      messageId,
      payload,
    );
  }

  /**
   * OCPP 1.6 Security Whitepaper LogStatusNotification.req. `requestId`
   * carries the id from the triggering GetLog.req (TriggerMessage-driven
   * `Idle` sends have none). The 2.0.1-only `AcceptedCanceled` is sent as
   * given, as for firmware above.
   */
  private log(status: UploadLogStatus, requestId?: number): void {
    const messageId = this.generateMessageId();
    // `AcceptedCanceled` is not a 1.6 status: the payload is sent as given.
    const payload = {
      status,
      ...(requestId !== undefined ? { requestId } : {}),
    } as LogStatusNotificationRequestV16;
    this.delivery.sendRequest(
      OCPPAction.LogStatusNotification,
      messageId,
      payload,
    );
  }

  /**
   * OCPP 1.6 Security Whitepaper SignedFirmwareStatusNotification.req —
   * the signed counterpart to FirmwareStatusNotification, carrying the
   * `requestId` from the triggering SignedUpdateFirmware.req.
   */
  private signedFirmware(status: FirmwareStatus, requestId?: number): void {
    const messageId = this.generateMessageId();
    const payload: SignedFirmwareStatusNotificationRequestV16 = {
      status,
      ...(requestId !== undefined ? { requestId } : {}),
    };
    this.delivery.sendRequest(
      OCPPAction.SignedFirmwareStatusNotification,
      messageId,
      payload,
    );
  }
}
