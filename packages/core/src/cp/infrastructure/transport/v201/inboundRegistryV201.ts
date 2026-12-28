import { stationNow } from "../stationNow";
import type {
  ClearedChargingLimitRequest as ClearedChargingLimitRequestV201,
  FirmwareStatusNotificationRequest as FirmwareStatusNotificationRequestV201,
  LogStatusNotificationRequest as LogStatusNotificationRequestV201,
  NotifyChargingLimitRequest as NotifyChargingLimitRequestV201,
  ReservationStatusUpdateRequest as ReservationStatusUpdateRequestV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type {
  AuthorizeRequest as AuthorizeRequestV201,
  BootNotificationRequest as BootNotificationRequestV201,
  DataTransferRequest as DataTransferRequestV201,
  GetBaseReportRequest as GetBaseReportRequestV201,
  GetBaseReportResponse as GetBaseReportResponseV201,
  GetCertificateStatusRequest as GetCertificateStatusRequestV201,
  GetReportRequest as GetReportRequestV201,
  GetReportResponse as GetReportResponseV201,
  GetVariablesRequest as GetVariablesRequestV201,
  HeartbeatRequest as HeartbeatRequestV201,
  MeterValuesRequest as MeterValuesRequestV201,
  NotifyCustomerInformationRequest as NotifyCustomerInformationRequestV201,
  NotifyDisplayMessagesRequest as NotifyDisplayMessagesRequestV201,
  NotifyReportRequest as NotifyReportRequestV201,
  ReportChargingProfilesRequest as ReportChargingProfilesRequestV201,
  ClearVariableMonitoringRequest as ClearVariableMonitoringRequestV201,
  SetMonitoringBaseRequest as SetMonitoringBaseRequestV201,
  SetMonitoringBaseResponse as SetMonitoringBaseResponseV201,
  SetMonitoringLevelRequest as SetMonitoringLevelRequestV201,
  SetVariableMonitoringRequest as SetVariableMonitoringRequestV201,
  SecurityEventNotificationRequest as SecurityEventNotificationRequestV201,
  SetVariablesRequest as SetVariablesRequestV201,
  SignCertificateRequest as SignCertificateRequestV201,
  StatusNotificationRequest as StatusNotificationRequestV201,
  TransactionEventRequest as TransactionEventRequestV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ReportDataType } from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { matchesComponentVariable } from "../../../domain/monitoring/selectMonitors";
import type { SignedCertificateUse } from "../../../domain/security/certificateUse";
import { LogType, type Logger } from "../../../shared/Logger";
import { REDACTED_VALUE } from "../../../shared/redaction";
import { DEVICE_MODEL } from "../../../domain/device-model/DeviceModelRegistry";
import type { SetVariablesResponse as SetVariablesResponseV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { buildBaseReportData, selectReportBase } from "./baseReportV201";
import { filterByComponentCriteria } from "./reportCriteria";
import { splitIntoSizedParts } from "./reportParts";
import {
  DEVICE_DATA_CTRLR_KEYS,
  REPORT_MAX_BYTES,
  REPORT_MAX_ITEMS,
} from "../../../domain/device-model/deviceDataCtrlrKeys";
import {
  buildCertificateHandlersV2x,
  V201_CERTIFICATE_MAPPING,
} from "./certificatesV201";
import {
  handleCostUpdatedAckV201,
  handleDataTransferAckV201,
  handleGetLocalListVersionAckV201,
  handleGetLogAckV201,
  handlePublishFirmwareAckV201,
  handleSendLocalListAckV201,
  handleSetNetworkProfileAckV201,
  handleUnpublishFirmwareAckV201,
  handleUpdateFirmwareAckV201,
} from "./csmsAcksV201";
import {
  handleCancelReservationV201,
  handleChangeAvailabilityV201,
  handleClearCacheV201,
  handleReserveNowV201,
  handleResetV201,
  handleTriggerMessageV201,
  handleUnlockConnectorV201,
} from "./coreControlV201";
import {
  handleGetVariablesV201,
  type DeviceModelContext,
} from "./getVariablesV201";
import { handleSetVariablesV201 } from "./setVariablesV201";
import { networkPriorityProblem } from "../../../domain/security/networkProfileFailover";
import { v201EvseExists } from "./topologyWireV201";
import {
  createGetMonitoringReportHandlerV201,
  handleClearVariableMonitoringV201,
  handleSetMonitoringLevelV201,
  handleSetVariableMonitoringV201,
  type NotifyMonitoringReportPayload,
} from "./variableMonitoringV201";
import type { NotifyEventPayload } from "./notifyEventV201";
import {
  handleGetTransactionStatusV201,
  handleRequestStartTransactionV201,
  handleRequestStopTransactionV201,
} from "./transactionControlV201";
import {
  handleClearChargingProfileV201,
  handleGetChargingProfilesV201,
  handleGetCompositeScheduleV201,
  handleSetChargingProfileV201,
} from "./smartChargingV201";
import { handleCustomerInformationV201 } from "./customerInformationV201";
import { DISPLAY_MESSAGE_ENTRIES_V201 } from "./displayMessagesV201";

import type { ActionRole, CallAction } from "@open-ocpp-stack/ocpp-ts/model";
import { payloadGuard } from "../../../shared/ocppPayloads";

/** The guard of an action's request: the schema the CSMS's CALL must meet. */
const request = (action: CallAction<"2.0.1", ActionRole>) =>
  payloadGuard("2.0.1", action, "request");

export type V201Action =
  | "BootNotification"
  | "Heartbeat"
  | "StatusNotification"
  | "TransactionEvent"
  | "MeterValues"
  | "Authorize"
  | "DataTransfer"
  | "NotifyReport"
  // #602: N09 report answering CustomerInformation.
  | "NotifyCustomerInformation"
  // #457: N02 report answering GetMonitoringReport.
  | "NotifyMonitoringReport"
  // #457: N07 variable-monitor events.
  | "NotifyEvent"
  | "ReportChargingProfiles"
  // #345: station-initiated firmware / log lifecycle reports (L01/L02, N01).
  | "FirmwareStatusNotification"
  | "LogStatusNotification"
  // #712: H04 / H01.FR.16-17 reservation ended without a transaction.
  | "ReservationStatusUpdate"
  // #456: A02 certificate signing and its security event (A02.FR.07).
  | "SignCertificate"
  | "SecurityEventNotification"
  // #537: M06 OCSP status of the station's V2G certificates.
  | "GetCertificateStatus"
  // O03 / O04 report answering GetDisplayMessages.
  | "NotifyDisplayMessages"
  // #931: K11-K13 external charging limits.
  | "NotifyChargingLimit"
  | "ClearedChargingLimit";

export type V201RequestPayload =
  | BootNotificationRequestV201
  | HeartbeatRequestV201
  | StatusNotificationRequestV201
  | TransactionEventRequestV201
  | MeterValuesRequestV201
  | AuthorizeRequestV201
  | DataTransferRequestV201
  | NotifyReportRequestV201
  | NotifyCustomerInformationRequestV201
  | NotifyMonitoringReportPayload
  | NotifyEventPayload
  | ReportChargingProfilesRequestV201
  | FirmwareStatusNotificationRequestV201
  | LogStatusNotificationRequestV201
  | ReservationStatusUpdateRequestV201
  | SignCertificateRequestV201
  | SecurityEventNotificationRequestV201
  | GetCertificateStatusRequestV201
  | NotifyDisplayMessagesRequestV201
  | NotifyChargingLimitRequestV201
  | ClearedChargingLimitRequestV201;

/**
 * #537: the station's SignCertificate flow (A02), owned by the 2.x message
 * handler, as the inbound TriggerMessage and CertificateSigned handlers
 * drive it.
 */
export interface V201CertificateSigning {
  /**
   * Generates a new key pair and CSR for `use` (A02.FR.02) and sends it in
   * a SignCertificateRequest naming `use` (A02.FR.03/13). Starts the
   * resend back-off over (A02.FR.19).
   */
  requestSignature(use: SignedCertificateUse): Promise<void>;
  /**
   * TriggerMessage SignCombinedCertificate (2.1 F06.FR.08, #553): a new
   * CSR sent without `certificateType`, which asks for one certificate for
   * both the CSMS connection and the 15118 connection. The simulator has no
   * 15118 stack, so the chain that answers is its Charging Station
   * certificate.
   */
  requestCombinedSignature(): Promise<void>;
  /**
   * A chain for `use` was just stored, before its CALLRESULT is written
   * (#564): a security-profile-3 station hands a new Charging Station
   * certificate to the transport as the next connection's TLS client
   * certificate now, so it is used even when the answer is dropped before it
   * is written (a manual disconnect while network simulation holds it).
   */
  certificateStored(use: SignedCertificateUse): void;
  /**
   * 2.1 A02.FR.26 / A03.FR.22: whether `requestId` is one the station sent in
   * a SignCertificateRequest. A CertificateSigned that carries another id is
   * Rejected.
   */
  isKnownSignRequestId(requestId: number): boolean;
  /**
   * A chain for `use` was installed, the only thing that ends its CSR's
   * resend back-off (a rejected chain leaves it running, #537): for a V2G
   * certificate the station asks the CSMS for the OCSP status of the certificate and its sub-CAs
   * (M06.FR.07); a security-profile-3 station reconnects with a new Charging
   * Station certificate as its TLS client certificate (A02.FR.08).
   */
  certificateInstalled(use: SignedCertificateUse): void;
  /**
   * A chain for `use` answered the pending CSR (its leaf carries the CSR's
   * key) but is not valid and was Rejected: the SignCertificate resends
   * stop until the CSMS triggers a new one (A02.FR.20, #587).
   */
  certificateRejected(use: SignedCertificateUse): void;
}

export interface V201InboundContext {
  readonly chargePoint: ChargePoint;
  readonly logger: Logger;
  readonly sendCall: (action: V201Action, payload: V201RequestPayload) => void;
  /** E14 (#554): whether TransactionEvents are still to be delivered, for
   *  one transaction or (no id) overall. Absent in unit-test contexts. */
  readonly hasTransactionEventsToDeliver?: (transactionId?: string) => boolean;
  /** Absent in contexts built without a message handler (unit tests). */
  readonly certificateSigning?: V201CertificateSigning;
  /**
   * Whether the CSMS's answer to the last BootNotificationRequest was
   * Accepted. Absent in contexts built without a message handler.
   */
  readonly bootAccepted?: () => boolean;
}

export interface V201HandlerResult {
  readonly response: unknown;
  readonly afterResult?: () => void;
  /** Answer with an RPC CALLERROR instead of a CALLRESULT (`response` is unused). */
  readonly callError?: { readonly code: string; readonly description: string };
}

export interface V201InboundHandler {
  readonly validate: (data: unknown) => boolean;
  /**
   * A handler may answer asynchronously (#456: certificate hashing). The
   * dispatcher awaits only a real promise, so a synchronous handler still
   * answers in the same tick as its CALL.
   */
  readonly handle: (
    payload: unknown,
    ctx: V201InboundContext,
  ) => V201HandlerResult | Promise<V201HandlerResult>;
}

export type V201InboundRegistry = ReadonlyMap<string, V201InboundHandler>;

/** The charge point's EVSEs and Targets, for a device-model lookup. */
function deviceModelContext(ctx: V201InboundContext): DeviceModelContext {
  return {
    evseExists: (evse) =>
      v201EvseExists(
        ctx.chargePoint.topology,
        evse,
        ctx.chargePoint.connectors,
      ),
    targets: ctx.chargePoint.deviceModelTargets,
    ocppVersion: ctx.chargePoint.ocppVersion,
    networkPriorityProblem: (raw) =>
      networkPriorityProblem(raw, ctx.chargePoint.networkProfiles),
  };
}

/**
 * One log line per SetVariables element. The value of a WriteOnly variable
 * (BasicAuthPassword) is never logged (A01.FR.11/12, #704).
 */
function logSetVariables(
  request: SetVariablesRequestV201,
  response: SetVariablesResponseV201,
  logger: Logger,
): void {
  request.setVariableData.forEach((data, i) => {
    const def = DEVICE_MODEL.find(
      data.component.name,
      data.variable.name,
      data.variable.instance,
    );
    const value =
      def?.mutability === "WriteOnly" ? REDACTED_VALUE : data.attributeValue;
    logger.info(
      `SetVariables ${data.component.name}.${data.variable.name}='${value}' → ${response.setVariableResult[i]?.attributeStatus}`,
      LogType.CONFIGURATION,
    );
  });
}

/** The EVSEs of the station's topology that still have a connector, with the
 *  numbers of those (#628); a connector removed at run time leaves the report,
 *  and its EVSE with the last one. */
function presentEvses(
  chargePoint: Pick<ChargePoint, "connectors" | "topology">,
): Map<number, number[]> {
  const { connectors, topology } = chargePoint;
  const evses = new Map<number, number[]>();
  for (const evseId of topology.evseIds) {
    const present = topology
      .connectorsOf(evseId)
      .flatMap((id, index) => (connectors.has(id) ? [index + 1] : []));
    if (present.length > 0) evses.set(evseId, present);
  }
  return evses;
}

/** Every variable of the charge point's device model, as reported. */
function fullReportData(ctx: V201InboundContext): ReportDataType[] {
  return buildBaseReportData(
    ctx.chargePoint.configuration,
    presentEvses(ctx.chargePoint),
    ctx.chargePoint.deviceModelTargets,
  );
}

/**
 * The ReportData as NotifyReport parts of at most `ItemsPerMessage[GetReport]`
 * entries and `BytesPerMessage[GetReport]` bytes (#605). Every part carries
 * the request's requestId (B07.FR.04, B08.FR.04), the first has seqNo 0 and
 * seqNo grows by one per part (B07.FR.10, B08.FR.14), and every part but the
 * last has tbc true (B08.FR.05).
 */
function notifyReportParts(
  requestId: number,
  reportData: readonly [ReportDataType, ...ReportDataType[]],
  ctx: V201InboundContext,
): NotifyReportRequestV201[] {
  const store = ctx.chargePoint.configuration;
  const limit = (key: string, fallback: number): number => {
    const v = Number(store.get(key)?.value);
    return Number.isInteger(v) && v >= 1 ? v : fallback;
  };
  const generatedAt = stationNow(ctx.chargePoint).toISOString();
  const part = (
    items: readonly ReportDataType[],
    seqNo: number,
    tbc: boolean,
  ): NotifyReportRequestV201 => ({
    requestId,
    generatedAt,
    seqNo,
    tbc,
    reportData: [...items] as [ReportDataType, ...ReportDataType[]],
  });
  // The OCPP-J CALL frame around the payload: [2,"<uuid>","NotifyReport",...].
  const frameBytes = (items: readonly ReportDataType[], seqNo: number) =>
    NOTIFY_REPORT_FRAME_BYTES +
    new TextEncoder().encode(JSON.stringify(part(items, seqNo, true))).length;
  return splitIntoSizedParts(
    reportData,
    limit(DEVICE_DATA_CTRLR_KEYS.itemsPerGetReport, REPORT_MAX_ITEMS),
    limit(DEVICE_DATA_CTRLR_KEYS.bytesPerGetReport, REPORT_MAX_BYTES),
    frameBytes,
  ).map((p) => part(p.items, p.seqNo, p.tbc));
}

/** `[2,"` + 36-character message id + `","NotifyReport",` + `]`. */
const NOTIFY_REPORT_FRAME_BYTES = 5 + 36 + 16 + 1;

export function handleGetBaseReportV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as GetBaseReportRequestV201;
  // B07.FR.01/FR.12: all three bases are supported, so NotSupported
  // (B07.FR.02) cannot happen for a request the schema accepted.
  const reportData = selectReportBase(fullReportData(ctx), req.reportBase);
  const first = reportData[0];
  if (first === undefined) {
    return {
      response: {
        status: "EmptyResultSet",
      } satisfies GetBaseReportResponseV201,
    };
  }

  return {
    response: { status: "Accepted" } satisfies GetBaseReportResponseV201,
    afterResult: () => {
      for (const part of notifyReportParts(
        req.requestId,
        [first, ...reportData.slice(1)],
        ctx,
      )) {
        ctx.sendCall("NotifyReport", part);
      }
    },
  };
}

export function handleGetReportV201(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const req = payload as GetReportRequestV201;
  const allData = fullReportData(ctx);
  let reportData = allData;

  if (req.componentVariable && req.componentVariable.length > 0) {
    const wanted = req.componentVariable;
    // B08.FR.11, FR.20-FR.25 (#538): name, instance and EVSE (connector)
    // of the component, name and instance of the variable, each a
    // wildcard when absent.
    reportData = reportData.filter((rd) =>
      wanted.some((cv) => matchesComponentVariable(rd, cv)),
    );
  }

  // B08.FR.05/07-10/13 (#701): the criteria narrow the components, ANDed
  // with the componentVariable filter above; the flags are built from the
  // full report so the selection cannot hide them.
  if (req.componentCriteria && req.componentCriteria.length > 0) {
    reportData = filterByComponentCriteria(
      reportData,
      req.componentCriteria,
      allData,
    );
  }

  const first = reportData[0];
  if (first === undefined) {
    return {
      response: {
        status: "EmptyResultSet",
      } satisfies GetReportResponseV201,
    };
  }

  return {
    response: { status: "Accepted" } satisfies GetReportResponseV201,
    afterResult: () => {
      for (const part of notifyReportParts(
        req.requestId,
        [first, ...reportData.slice(1)],
        ctx,
      )) {
        ctx.sendCall("NotifyReport", part);
      }
    },
  };
}

export function buildV201InboundRegistry(): V201InboundRegistry {
  const certificateHandlers = buildCertificateHandlersV2x(
    V201_CERTIFICATE_MAPPING,
  );
  return new Map<string, V201InboundHandler>([
    [
      "GetVariables",
      {
        validate: request("GetVariables"),
        handle: (p, ctx) => ({
          response: handleGetVariablesV201(
            p as GetVariablesRequestV201,
            ctx.chargePoint.configuration,
            deviceModelContext(ctx),
          ),
        }),
      },
    ],
    [
      "SetVariables",
      {
        validate: request("SetVariables"),
        handle: (p, ctx) => {
          const request = p as SetVariablesRequestV201;
          const response = handleSetVariablesV201(
            request,
            ctx.chargePoint.configuration,
            deviceModelContext(ctx),
          );
          logSetVariables(request, response, ctx.logger);
          return { response };
        },
      },
    ],
    [
      "GetBaseReport",
      {
        validate: request("GetBaseReport"),
        handle: handleGetBaseReportV201,
      },
    ],
    [
      "RequestStartTransaction",
      {
        validate: request("RequestStartTransaction"),
        handle: handleRequestStartTransactionV201,
      },
    ],
    [
      "RequestStopTransaction",
      {
        validate: request("RequestStopTransaction"),
        handle: handleRequestStopTransactionV201,
      },
    ],
    [
      "GetTransactionStatus",
      {
        validate: request("GetTransactionStatus"),
        handle: handleGetTransactionStatusV201,
      },
    ],
    [
      "Reset",
      {
        validate: request("Reset"),
        handle: handleResetV201,
      },
    ],
    [
      "ChangeAvailability",
      {
        validate: request("ChangeAvailability"),
        handle: handleChangeAvailabilityV201,
      },
    ],
    [
      "UnlockConnector",
      {
        validate: request("UnlockConnector"),
        handle: handleUnlockConnectorV201,
      },
    ],
    [
      "TriggerMessage",
      {
        validate: request("TriggerMessage"),
        handle: handleTriggerMessageV201,
      },
    ],
    [
      "ClearCache",
      {
        validate: request("ClearCache"),
        handle: handleClearCacheV201,
      },
    ],
    [
      "ReserveNow",
      {
        validate: request("ReserveNow"),
        handle: handleReserveNowV201,
      },
    ],
    [
      "CancelReservation",
      {
        validate: request("CancelReservation"),
        handle: handleCancelReservationV201,
      },
    ],
    [
      "SetChargingProfile",
      {
        validate: request("SetChargingProfile"),
        handle: handleSetChargingProfileV201,
      },
    ],
    [
      "ClearChargingProfile",
      {
        validate: request("ClearChargingProfile"),
        handle: handleClearChargingProfileV201,
      },
    ],
    [
      "GetChargingProfiles",
      {
        validate: request("GetChargingProfiles"),
        handle: handleGetChargingProfilesV201,
      },
    ],
    [
      "GetCompositeSchedule",
      {
        validate: request("GetCompositeSchedule"),
        handle: handleGetCompositeScheduleV201,
      },
    ],
    [
      "GetReport",
      {
        validate: request("GetReport"),
        handle: handleGetReportV201,
      },
    ],
    [
      "GetMonitoringReport",
      {
        validate: request("GetMonitoringReport"),
        handle: createGetMonitoringReportHandlerV201("v201"),
      },
    ],
    [
      "SetMonitoringBase",
      {
        validate: request("SetMonitoringBase"),
        handle: (p, ctx) => ({
          response: {
            status: ctx.chargePoint.monitoring.applyMonitoringBase(
              (p as SetMonitoringBaseRequestV201).monitoringBase,
            ),
          } satisfies SetMonitoringBaseResponseV201,
        }),
      },
    ],
    [
      "SetMonitoringLevel",
      {
        validate: request("SetMonitoringLevel"),
        handle: (p, ctx) => ({
          response: handleSetMonitoringLevelV201(
            p as SetMonitoringLevelRequestV201,
            ctx.chargePoint.monitoring,
          ),
        }),
      },
    ],
    [
      "SetNetworkProfile",
      {
        validate: request("SetNetworkProfile"),
        handle: handleSetNetworkProfileAckV201,
      },
    ],
    [
      "SendLocalList",
      {
        validate: request("SendLocalList"),
        handle: handleSendLocalListAckV201,
      },
    ],
    [
      "GetLog",
      {
        validate: request("GetLog"),
        handle: handleGetLogAckV201,
      },
    ],
    ...DISPLAY_MESSAGE_ENTRIES_V201,
    [
      "CustomerInformation",
      {
        validate: request("CustomerInformation"),
        handle: handleCustomerInformationV201,
      },
    ],
    [
      "DataTransfer",
      {
        validate: request("DataTransfer"),
        handle: handleDataTransferAckV201,
      },
    ],
    [
      "CertificateSigned",
      {
        validate: request("CertificateSigned"),
        handle: certificateHandlers.CertificateSigned,
      },
    ],
    [
      "DeleteCertificate",
      {
        validate: request("DeleteCertificate"),
        handle: certificateHandlers.DeleteCertificate,
      },
    ],
    [
      "GetInstalledCertificateIds",
      {
        validate: request("GetInstalledCertificateIds"),
        handle: certificateHandlers.GetInstalledCertificateIds,
      },
    ],
    [
      "InstallCertificate",
      {
        validate: request("InstallCertificate"),
        handle: certificateHandlers.InstallCertificate,
      },
    ],
    [
      "PublishFirmware",
      {
        validate: request("PublishFirmware"),
        handle: handlePublishFirmwareAckV201,
      },
    ],
    [
      "UnpublishFirmware",
      {
        validate: request("UnpublishFirmware"),
        handle: handleUnpublishFirmwareAckV201,
      },
    ],
    [
      "UpdateFirmware",
      {
        validate: request("UpdateFirmware"),
        handle: handleUpdateFirmwareAckV201,
      },
    ],
    [
      "GetLocalListVersion",
      {
        validate: request("GetLocalListVersion"),
        handle: handleGetLocalListVersionAckV201,
      },
    ],
    [
      "CostUpdated",
      {
        validate: request("CostUpdated"),
        handle: handleCostUpdatedAckV201,
      },
    ],
    [
      "SetVariableMonitoring",
      {
        validate: request("SetVariableMonitoring"),
        handle: (p, ctx) => ({
          response: handleSetVariableMonitoringV201(
            p as SetVariableMonitoringRequestV201,
            ctx.chargePoint.monitoring,
            ctx.chargePoint.configuration,
            deviceModelContext(ctx),
          ),
        }),
      },
    ],
    [
      "ClearVariableMonitoring",
      {
        validate: request("ClearVariableMonitoring"),
        handle: (p, ctx) => ({
          response: handleClearVariableMonitoringV201(
            p as ClearVariableMonitoringRequestV201,
            ctx.chargePoint.monitoring,
          ),
        }),
      },
    ],
  ]);
}
