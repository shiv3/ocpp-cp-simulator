// The OCPP 1.6 payload unions the handler dispatches on (#877).
import type {
  AuthorizeResponse as AuthorizeResponseV16,
  BootNotificationResponse as BootNotificationResponseV16,
  CancelReservationRequest as CancelReservationRequestV16,
  CertificateSignedRequest as CertificateSignedRequestV16,
  ChangeAvailabilityRequest as ChangeAvailabilityRequestV16,
  ChangeConfigurationRequest as ChangeConfigurationRequestV16,
  ChangeConfigurationResponse as ChangeConfigurationResponseV16,
  ClearCacheRequest as ClearCacheRequestV16,
  ClearChargingProfileRequest as ClearChargingProfileRequestV16,
  DataTransferResponse as DataTransferResponseV16,
  DeleteCertificateRequest as DeleteCertificateRequestV16,
  DiagnosticsStatusNotificationResponse as DiagnosticsStatusNotificationResponseV16,
  ExtendedTriggerMessageRequest as ExtendedTriggerMessageRequestV16,
  FirmwareStatusNotificationResponse as FirmwareStatusNotificationResponseV16,
  GetCompositeScheduleRequest as GetCompositeScheduleRequestV16,
  GetConfigurationRequest as GetConfigurationRequestV16,
  GetDiagnosticsRequest as GetDiagnosticsRequestV16,
  GetInstalledCertificateIdsRequest as GetInstalledCertificateIdsRequestV16,
  GetLocalListVersionRequest as GetLocalListVersionRequestV16,
  GetLogRequest as GetLogRequestV16,
  HeartbeatResponse as HeartbeatResponseV16,
  InstallCertificateRequest as InstallCertificateRequestV16,
  LogStatusNotificationResponse as LogStatusNotificationResponseV16,
  MeterValuesResponse as MeterValuesResponseV16,
  RemoteStartTransactionRequest as RemoteStartTransactionRequestV16,
  RemoteStopTransactionRequest as RemoteStopTransactionRequestV16,
  ReserveNowRequest as ReserveNowRequestV16,
  ResetRequest as ResetRequestV16,
  SecurityEventNotificationResponse as SecurityEventNotificationResponseV16,
  SendLocalListRequest as SendLocalListRequestV16,
  SetChargingProfileRequest as SetChargingProfileRequestV16,
  SignCertificateResponse as SignCertificateResponseV16,
  SignedFirmwareStatusNotificationResponse as SignedFirmwareStatusNotificationResponseV16,
  SignedUpdateFirmwareRequest as SignedUpdateFirmwareRequestV16,
  StartTransactionResponse as StartTransactionResponseV16,
  StatusNotificationResponse as StatusNotificationResponseV16,
  StopTransactionResponse as StopTransactionResponseV16,
  TriggerMessageRequest as TriggerMessageRequestV16,
  UnlockConnectorRequest as UnlockConnectorRequestV16,
  UpdateFirmwareRequest as UpdateFirmwareRequestV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";

type CoreOcppMessagePayloadCall =
  | ChangeAvailabilityRequestV16
  | ChangeConfigurationRequestV16
  | ClearCacheRequestV16
  | GetConfigurationRequestV16
  | RemoteStartTransactionRequestV16
  | RemoteStopTransactionRequestV16
  | ResetRequestV16
  | UnlockConnectorRequestV16;

type FirmwareManagementOcppMessagePayloadCall =
  | GetDiagnosticsRequestV16
  | UpdateFirmwareRequestV16
  | SignedUpdateFirmwareRequestV16;

type LocalAuthListManagementOcppMessagePayloadCall =
  GetLocalListVersionRequestV16 | SendLocalListRequestV16;

type ReservationOcppMessagePayloadCall =
  CancelReservationRequestV16 | ReserveNowRequestV16;

type SmartChargingOcppMessagePayloadCall =
  | ClearChargingProfileRequestV16
  | GetCompositeScheduleRequestV16
  | SetChargingProfileRequestV16;

type RemoteTriggerOcppMessagePayloadCall =
  TriggerMessageRequestV16 | ExtendedTriggerMessageRequestV16;

type SecurityExtensionOcppMessagePayloadCall =
  | CertificateSignedRequestV16
  | InstallCertificateRequestV16
  | GetInstalledCertificateIdsRequestV16
  | DeleteCertificateRequestV16
  | GetLogRequestV16;

export type OcppMessagePayloadCall =
  | CoreOcppMessagePayloadCall
  | FirmwareManagementOcppMessagePayloadCall
  | LocalAuthListManagementOcppMessagePayloadCall
  | ReservationOcppMessagePayloadCall
  | SmartChargingOcppMessagePayloadCall
  | RemoteTriggerOcppMessagePayloadCall
  | SecurityExtensionOcppMessagePayloadCall;

type CoreOcppMessagePayloadCallResult =
  | AuthorizeResponseV16
  | BootNotificationResponseV16
  | ChangeConfigurationResponseV16
  | DataTransferResponseV16
  | HeartbeatResponseV16
  | MeterValuesResponseV16
  | StartTransactionResponseV16
  | StatusNotificationResponseV16
  | StopTransactionResponseV16;

type FirmwareManagementOcppMessagePayloadCallResult =
  | DiagnosticsStatusNotificationResponseV16
  | FirmwareStatusNotificationResponseV16
  | SignedFirmwareStatusNotificationResponseV16;

type SecurityExtensionOcppMessagePayloadCallResult =
  | SecurityEventNotificationResponseV16
  | SignCertificateResponseV16
  | LogStatusNotificationResponseV16;

export type OcppMessagePayloadCallResult =
  | CoreOcppMessagePayloadCallResult
  | FirmwareManagementOcppMessagePayloadCallResult
  | SecurityExtensionOcppMessagePayloadCallResult;
