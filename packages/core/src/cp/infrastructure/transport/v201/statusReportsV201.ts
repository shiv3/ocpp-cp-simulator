// OCPP 2.x firmware, log and diagnostics status notifications of
// OCPPMessageHandlerV201: the station event, turned into its CALL (M10).
import type {
  FirmwareStatusNotificationRequest as FirmwareStatusNotificationRequestV201,
  LogStatusNotificationRequest as LogStatusNotificationRequestV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { StatusReport } from "../../../domain/transport/StationEvent";
import type {
  DiagnosticsStatus,
  FirmwareStatus,
  UploadLogStatus,
} from "../../../domain/types/FirmwareLogStatus";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import type { V201Action, V201RequestPayload } from "./inboundRegistryV201";

/** What the status reports need from the 2.x handler. */
export interface StatusReportsV201Context {
  readonly chargePoint: Pick<
    ChargePoint,
    "lastFirmwareRequestId" | "lastLogRequestId"
  >;
  readonly logger: Logger;
  generateMessageId(): string;
  send(
    action: V201Action,
    messageId: string,
    payload: V201RequestPayload,
  ): void;
}

export class StatusReportsV201 {
  private readonly chargePoint: StatusReportsV201Context["chargePoint"];
  private readonly logger: Logger;
  private readonly generateMessageId: () => string;
  private readonly sendCall: StatusReportsV201Context["send"];

  constructor(context: StatusReportsV201Context) {
    this.chargePoint = context.chargePoint;
    this.logger = context.logger;
    this.generateMessageId = () => context.generateMessageId();
    this.sendCall = (action, id, payload) => context.send(action, id, payload);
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

  private diagnostics(_status: DiagnosticsStatus): void {
    this.logger.warn(
      "[v2.0.1] DiagnosticsStatusNotification not supported in OCPP 2.0.1",
      LogType.OCPP,
    );
  }

  /**
   * L01/L02 FirmwareStatusNotification.req (#345). Until this existed the
   * method was a warn-only stub whose message said 2.0.1 had no such
   * message; it does, and an accepted UpdateFirmware can now be followed
   * through. `requestId` names the UpdateFirmware the report belongs to —
   * the caller's, or the one this station last accepted.
   */
  private firmware(status: FirmwareStatus, requestId?: number): void {
    const id = this.generateMessageId();
    // L01: `Idle` (only sent for a TriggerMessage with no update in
    // progress) names no update, so it carries no requestId (#596).
    const effectiveRequestId =
      requestId ??
      (status === "Idle" ? undefined : this.chargePoint.lastFirmwareRequestId);
    const payload: FirmwareStatusNotificationRequestV201 = {
      status,
      ...(effectiveRequestId !== undefined
        ? { requestId: effectiveRequestId }
        : {}),
    };
    this.sendCall("FirmwareStatusNotification", id, payload);
  }

  /** N01 LogStatusNotification.req (#345); `requestId` as above, from the
   *  GetLog this station last accepted when the caller gives none. */
  private log(status: UploadLogStatus, requestId?: number): void {
    const id = this.generateMessageId();
    // N01: as for FirmwareStatusNotification, `Idle` names no upload (#596).
    const effectiveRequestId =
      requestId ??
      (status === "Idle" ? undefined : this.chargePoint.lastLogRequestId);
    const payload: LogStatusNotificationRequestV201 = {
      status,
      ...(effectiveRequestId !== undefined
        ? { requestId: effectiveRequestId }
        : {}),
    };
    this.sendCall("LogStatusNotification", id, payload);
  }

  /**
   * 1.6 Security Whitepaper only. In 2.0.1 a signed update is the ordinary
   * UpdateFirmware (its `firmware.signature`) followed by the ordinary
   * FirmwareStatusNotification, whose status set is exactly the Whitepaper's
   * — so this is that message (#345).
   */
  private signedFirmware(status: FirmwareStatus, requestId?: number): void {
    this.logger.debug(
      "[v2.0.1] SignedFirmwareStatusNotification is 1.6-Whitepaper-only; sending FirmwareStatusNotification, which carries the same statuses",
      LogType.OCPP,
    );
    this.firmware(status, requestId);
  }
}
