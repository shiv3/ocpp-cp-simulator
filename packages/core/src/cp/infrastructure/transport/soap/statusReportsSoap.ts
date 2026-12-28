// SOAP firmware, log and diagnostics status notifications of OCPPSoapHandler:
// the station event, turned into a SOAP request on 1.6S and a log line on the
// dialects (and, for log and signed firmware, on 1.6S too) that have none (M10).
import type { DiagnosticsStatusNotificationRequest as DiagnosticsStatusNotificationRequestV16 } from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { StatusReport } from "../../../domain/transport/StationEvent";
import type {
  DiagnosticsStatus,
  FirmwareStatus,
  UploadLogStatus,
} from "../../../domain/types/FirmwareLogStatus";
import { OCPP_1_6_SOAP } from "../../../domain/types/OcppVersion";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import type { SoapDialect } from "./dialect";
import type { SoapRequestQueue } from "./soapRequestQueue";
import { soapPayload } from "./soapConverters";

/** What the status reports need from the SOAP handler. */
export interface StatusReportsSoapContext {
  readonly logger: Logger;
  readonly dialect: Pick<SoapDialect, "version">;
  readonly requests: Pick<SoapRequestQueue, "enqueueRequest">;
}

export class StatusReportsSoap {
  private readonly logger: Logger;
  private readonly dialect: StatusReportsSoapContext["dialect"];
  private readonly requests: StatusReportsSoapContext["requests"];

  constructor(context: StatusReportsSoapContext) {
    this.logger = context.logger;
    this.dialect = context.dialect;
    this.requests = context.requests;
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

  private diagnostics(status: DiagnosticsStatus): void {
    const payload: DiagnosticsStatusNotificationRequestV16 = { status };
    if (this.dialect.version === OCPP_1_6_SOAP) {
      // For 1.6S, actually send the DiagnosticsStatusNotification request
      this.requests.enqueueRequest(
        "DiagnosticsStatusNotification",
        soapPayload(payload),
        (env) => {
          this.logger.info(
            `DiagnosticsStatusNotification response: ${JSON.stringify(env.payload)}`,
            LogType.OCPP,
          );
        },
      );
    } else {
      this.logger.warn(
        `${this.dialect.version} SOAP DiagnosticsStatusNotification is not implemented in this client slice: ${JSON.stringify(payload)}`,
        LogType.OCPP,
      );
    }
  }

  private firmware(status: FirmwareStatus, _requestId?: number): void {
    // SOAP 1.x FirmwareStatusNotification carries no requestId, and a
    // 2.0.1-only status is sent as given, as on the 1.6 WebSocket wire.
    const payload = { status };
    if (this.dialect.version === OCPP_1_6_SOAP) {
      // For 1.6S, actually send the FirmwareStatusNotification request
      this.requests.enqueueRequest(
        "FirmwareStatusNotification",
        soapPayload(payload),
        (env) => {
          this.logger.info(
            `FirmwareStatusNotification response: ${JSON.stringify(env.payload)}`,
            LogType.OCPP,
          );
        },
      );
    } else {
      this.logger.warn(
        `${this.dialect.version} SOAP FirmwareStatusNotification is not implemented in this client slice: ${JSON.stringify(payload)}`,
        LogType.OCPP,
      );
    }
  }

  private log(status: UploadLogStatus, requestId?: number): void {
    this.logger.warn(
      `${this.dialect.version} SOAP has no security extension; ignoring LogStatusNotification ${JSON.stringify({ status, requestId })}`,
      LogType.OCPP,
    );
  }

  private signedFirmware(status: FirmwareStatus, requestId?: number): void {
    this.logger.warn(
      `${this.dialect.version} SOAP has no security extension; ignoring SignedFirmwareStatusNotification ${JSON.stringify({ status, requestId })}`,
      LogType.OCPP,
    );
  }
}
