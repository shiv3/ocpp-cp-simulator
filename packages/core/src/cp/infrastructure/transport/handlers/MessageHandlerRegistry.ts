import type {
  AuthorizeResponse as AuthorizeResponseV16,
  BootNotificationResponse as BootNotificationResponseV16,
  CancelReservationRequest as CancelReservationRequestV16,
  CancelReservationResponse as CancelReservationResponseV16,
  CertificateSignedRequest as CertificateSignedRequestV16,
  CertificateSignedResponse as CertificateSignedResponseV16,
  ChangeConfigurationRequest as ChangeConfigurationRequestV16,
  ChangeConfigurationResponse as ChangeConfigurationResponseV16,
  ClearCacheRequest as ClearCacheRequestV16,
  ClearCacheResponse as ClearCacheResponseV16,
  DataTransferResponse as DataTransferResponseV16,
  DeleteCertificateRequest as DeleteCertificateRequestV16,
  DeleteCertificateResponse as DeleteCertificateResponseV16,
  ExtendedTriggerMessageRequest as ExtendedTriggerMessageRequestV16,
  ExtendedTriggerMessageResponse as ExtendedTriggerMessageResponseV16,
  GetConfigurationRequest as GetConfigurationRequestV16,
  GetConfigurationResponse as GetConfigurationResponseV16,
  GetDiagnosticsRequest as GetDiagnosticsRequestV16,
  GetDiagnosticsResponse as GetDiagnosticsResponseV16,
  GetInstalledCertificateIdsRequest as GetInstalledCertificateIdsRequestV16,
  GetInstalledCertificateIdsResponse as GetInstalledCertificateIdsResponseV16,
  GetLocalListVersionRequest as GetLocalListVersionRequestV16,
  GetLocalListVersionResponse as GetLocalListVersionResponseV16,
  GetLogRequest as GetLogRequestV16,
  GetLogResponse as GetLogResponseV16,
  HeartbeatResponse as HeartbeatResponseV16,
  InstallCertificateRequest as InstallCertificateRequestV16,
  InstallCertificateResponse as InstallCertificateResponseV16,
  MeterValuesResponse as MeterValuesResponseV16,
  RemoteStartTransactionRequest as RemoteStartTransactionRequestV16,
  RemoteStartTransactionResponse as RemoteStartTransactionResponseV16,
  RemoteStopTransactionRequest as RemoteStopTransactionRequestV16,
  RemoteStopTransactionResponse as RemoteStopTransactionResponseV16,
  ReserveNowRequest as ReserveNowRequestV16,
  ReserveNowResponse as ReserveNowResponseV16,
  ResetRequest as ResetRequestV16,
  ResetResponse as ResetResponseV16,
  SendLocalListRequest as SendLocalListRequestV16,
  SendLocalListResponse as SendLocalListResponseV16,
  SignedUpdateFirmwareRequest as SignedUpdateFirmwareRequestV16,
  SignedUpdateFirmwareResponse as SignedUpdateFirmwareResponseV16,
  StartTransactionResponse as StartTransactionResponseV16,
  StatusNotificationResponse as StatusNotificationResponseV16,
  StopTransactionResponse as StopTransactionResponseV16,
  TriggerMessageRequest as TriggerMessageRequestV16,
  TriggerMessageResponse as TriggerMessageResponseV16,
  UnlockConnectorRequest as UnlockConnectorRequestV16,
  UnlockConnectorResponse as UnlockConnectorResponseV16,
  UpdateFirmwareRequest as UpdateFirmwareRequestV16,
  UpdateFirmwareResponse as UpdateFirmwareResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { OCPPAction } from "../../../domain/types/OcppTypes";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Logger } from "../../../shared/Logger";
import type { HandlerOutcome } from "./HandlerOutcome";

/**
 * Context provided to message handlers
 */
export interface HandlerContext {
  chargePoint: ChargePoint;
  logger: Logger;
}

/**
 * Interface for handling CALL messages (requests from central system to charge point).
 *
 * `handle()` may return its response synchronously or as a `Promise` — the
 * latter is needed by InstallCertificate and CertificateSigned, which hash
 * certificates via WebCrypto, and by GetInstalledCertificateIds and
 * DeleteCertificate, which wait for those operations in CertificateStore.
 * `OCPPMessageHandler.handleCall` awaits the result of one CALL, but does
 * not wait for one CALL to finish before starting the next.
 *
 * Handlers may also return a `HandlerOutcome` to schedule a post-response
 * side effect (running after the CALLRESULT settles, via the ResponseEffectQueue).
 */
export interface CallHandler<TRequest = unknown, TResponse = unknown> {
  handle(
    payload: TRequest,
    context: HandlerContext,
  ): TResponse | HandlerOutcome | Promise<TResponse | HandlerOutcome>;
}

/**
 * Interface for handling CALLRESULT messages (responses from central system to charge point)
 */
export interface CallResultHandler<TPayload = unknown> {
  handle(payload: TPayload, context: HandlerContext): void;
}

/**
 * Registry for message handlers using Strategy Pattern
 */
export class MessageHandlerRegistry {
  private callHandlers: Map<OCPPAction, CallHandler<unknown, unknown>> =
    new Map();

  private callResultHandlers: Map<OCPPAction, CallResultHandler<unknown>> =
    new Map();

  /**
   * Register a handler for CALL messages (incoming requests)
   */
  registerCallHandler<TRequest, TResponse>(
    action: OCPPAction,
    handler: CallHandler<TRequest, TResponse>,
  ): void {
    this.callHandlers.set(action, handler as CallHandler<unknown, unknown>);
  }

  /**
   * Register a handler for CALLRESULT messages (incoming responses)
   */
  registerCallResultHandler<TPayload>(
    action: OCPPAction,
    handler: CallResultHandler<TPayload>,
  ): void {
    this.callResultHandlers.set(action, handler as CallResultHandler<unknown>);
  }

  /**
   * Get handler for CALL messages
   */
  getCallHandler(
    action: OCPPAction,
  ): CallHandler<unknown, unknown> | undefined {
    return this.callHandlers.get(action);
  }

  /**
   * Get handler for CALLRESULT messages
   */
  getCallResultHandler(
    action: OCPPAction,
  ): CallResultHandler<unknown> | undefined {
    return this.callResultHandlers.get(action);
  }

  /**
   * Check if a CALL handler is registered
   */
  hasCallHandler(action: OCPPAction): boolean {
    return this.callHandlers.has(action);
  }

  /**
   * Check if a CALLRESULT handler is registered
   */
  hasCallResultHandler(action: OCPPAction): boolean {
    return this.callResultHandlers.has(action);
  }
}

// Type-safe handler factory helpers
export type CallHandlerMap = {
  [OCPPAction.RemoteStartTransaction]: CallHandler<
    RemoteStartTransactionRequestV16,
    RemoteStartTransactionResponseV16
  >;
  [OCPPAction.RemoteStopTransaction]: CallHandler<
    RemoteStopTransactionRequestV16,
    RemoteStopTransactionResponseV16
  >;
  [OCPPAction.Reset]: CallHandler<ResetRequestV16, ResetResponseV16>;
  [OCPPAction.GetDiagnostics]: CallHandler<
    GetDiagnosticsRequestV16,
    GetDiagnosticsResponseV16
  >;
  [OCPPAction.TriggerMessage]: CallHandler<
    TriggerMessageRequestV16,
    TriggerMessageResponseV16
  >;
  [OCPPAction.GetConfiguration]: CallHandler<
    GetConfigurationRequestV16,
    GetConfigurationResponseV16
  >;
  [OCPPAction.ChangeConfiguration]: CallHandler<
    ChangeConfigurationRequestV16,
    ChangeConfigurationResponseV16
  >;
  [OCPPAction.ClearCache]: CallHandler<
    ClearCacheRequestV16,
    ClearCacheResponseV16
  >;
  [OCPPAction.UnlockConnector]: CallHandler<
    UnlockConnectorRequestV16,
    UnlockConnectorResponseV16
  >;
  [OCPPAction.ReserveNow]: CallHandler<
    ReserveNowRequestV16,
    ReserveNowResponseV16
  >;
  [OCPPAction.CancelReservation]: CallHandler<
    CancelReservationRequestV16,
    CancelReservationResponseV16
  >;
  [OCPPAction.GetLocalListVersion]: CallHandler<
    GetLocalListVersionRequestV16,
    GetLocalListVersionResponseV16
  >;
  [OCPPAction.SendLocalList]: CallHandler<
    SendLocalListRequestV16,
    SendLocalListResponseV16
  >;
  [OCPPAction.UpdateFirmware]: CallHandler<
    UpdateFirmwareRequestV16,
    UpdateFirmwareResponseV16
  >;
  [OCPPAction.CertificateSigned]: CallHandler<
    CertificateSignedRequestV16,
    CertificateSignedResponseV16
  >;
  [OCPPAction.ExtendedTriggerMessage]: CallHandler<
    ExtendedTriggerMessageRequestV16,
    ExtendedTriggerMessageResponseV16
  >;
  [OCPPAction.InstallCertificate]: CallHandler<
    InstallCertificateRequestV16,
    InstallCertificateResponseV16
  >;
  [OCPPAction.GetInstalledCertificateIds]: CallHandler<
    GetInstalledCertificateIdsRequestV16,
    GetInstalledCertificateIdsResponseV16
  >;
  [OCPPAction.DeleteCertificate]: CallHandler<
    DeleteCertificateRequestV16,
    DeleteCertificateResponseV16
  >;
  [OCPPAction.GetLog]: CallHandler<GetLogRequestV16, GetLogResponseV16>;
  [OCPPAction.SignedUpdateFirmware]: CallHandler<
    SignedUpdateFirmwareRequestV16,
    SignedUpdateFirmwareResponseV16
  >;
};

export type CallResultHandlerMap = {
  [OCPPAction.BootNotification]: CallResultHandler<BootNotificationResponseV16>;
  [OCPPAction.Authorize]: CallResultHandler<AuthorizeResponseV16>;
  [OCPPAction.StartTransaction]: CallResultHandler<StartTransactionResponseV16>;
  [OCPPAction.StopTransaction]: CallResultHandler<StopTransactionResponseV16>;
  [OCPPAction.Heartbeat]: CallResultHandler<HeartbeatResponseV16>;
  [OCPPAction.MeterValues]: CallResultHandler<MeterValuesResponseV16>;
  [OCPPAction.StatusNotification]: CallResultHandler<StatusNotificationResponseV16>;
  [OCPPAction.DataTransfer]: CallResultHandler<DataTransferResponseV16>;
};
