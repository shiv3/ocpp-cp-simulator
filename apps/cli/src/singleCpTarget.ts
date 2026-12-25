import type { ScenarioRunOptions } from "./service/scenarioRun";
import type { ResponseOverrideRequest } from "@ocpp-cp-simulator/core/cp/domain/charge-point/responseOverrideRequest";
import type { StartTransactionOutcome } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import * as fs from "fs";
import { requireRunnable } from "@ocpp-cp-simulator/core/cp/application/scenario/scenarioPreflight";
import type {
  DataTransferData,
  DataTransferResult,
} from "@ocpp-cp-simulator/core/cp/domain/types/DataTransfer";
import type {
  OcppCallOutcome,
  OcppCallRequest,
  RawFrameOutcome,
  RawFrameRequest,
  CallResultErrorOutcome,
  CallResultErrorRequest,
  OcppSendOutcome,
  OcppSendRequest,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppCall";
import type {
  Get15118EVCertificateRequest,
  Get15118EVCertificateResult,
} from "@ocpp-cp-simulator/core/cp/domain/security/get15118EVCertificate";
import type {
  DiagnosticsStatus,
  FirmwareStatus,
  UploadLogStatus,
} from "@ocpp-cp-simulator/core/cp/domain/types/FirmwareLogStatus";

import type {
  AuthorizationCacheSeedEntry,
  AuthorizationCacheView,
} from "@ocpp-cp-simulator/core/cp/domain/auth/AuthorizationCacheSeed";
import type { CLIChargePointService } from "./service";
import type {
  WaitForRequest,
  WaitForResult,
  WaitQuietRequest,
  WaitQuietResult,
} from "./service/waits";
import {
  defaultAutoTrafficConfig,
  type AutoTrafficConfig,
} from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import type {
  ChargePointService,
  ChargePointSnapshot,
  ScenarioTemplateInfo,
} from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { ChargePointStatus } from "./types";
import type {
  EVSettings,
  EVSettingsPatch,
} from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import type { ActiveChargingProfile } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";
import type {
  ScenarioDefinition,
  ScenarioExecutionContext,
  ScenarioMode,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { ScenarioRunResult } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioAssertions";
import type {
  HistoryOptions,
  StateHistoryEntry,
} from "@ocpp-cp-simulator/core/cp/domain/services/StateSnapshot";
import type {
  OCPPStatus,
  StatusNotificationOptions,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type {
  MeterReadingContext,
  StartTransactionCommandOptions,
  IdTokenTypeName,
  StopTransactionCommandOptions,
  TransactionUpdateOptions,
} from "@ocpp-cp-simulator/core/cp/domain/connector/Transaction";

import type { ShutdownStopReport } from "./server/gracefulShutdown";
import {
  facadeDisconnect,
  facadeIdTag,
  facadeRunScenario,
  type DisconnectCommandOptions,
  type ScenarioStartOptions,
} from "./singleCpCommandExtras";

interface WaitCapableService {
  waitFor(id: string, request: WaitForRequest): Promise<WaitForResult>;
  waitQuiet(id: string, request: WaitQuietRequest): Promise<WaitQuietResult>;
}

function requireWaits(service: ChargePointService): WaitCapableService {
  const candidate = service as Partial<WaitCapableService>;
  if (!candidate.waitFor || !candidate.waitQuiet) {
    throw new Error("wait_for / wait_quiet need a daemon-backed charge point");
  }
  return candidate as WaitCapableService;
}

export interface FacadeSingleCpTarget {
  readonly chargePointService: ChargePointService;
  readonly cpId: string;
}

export interface SingleCpRuntimeTarget extends FacadeSingleCpTarget {
  readonly eventSource: Pick<CLIChargePointService, "onEvent">;
  /** Sends the station's BootNotification again (core's own payload). */
  resendBoot(): void;
  /**
   * Starts a bundled template with run options only the process that owns the
   * station may give: a hook runner and a profile (#1166). It is not in the
   * command table, so JSON-Lines, RPC and the daemon cannot reach it.
   */
  runTemplateWith(
    connectorId: number,
    templateId: string,
    options: ScenarioRunOptions & {
      /** Rewrites the template's definition before it loads. */
      readonly transformScenario?: (
        definition: ScenarioDefinition,
      ) => ScenarioDefinition;
    },
  ): { scenarioId: string };
  /**
   * Ends every transaction still running on the station with the station's
   * own stop path and waits, up to `waitMs`, for the CSMS to answer (#1202).
   */
  stopOpenTransactions(waitMs: number): Promise<ShutdownStopReport>;
  cleanup(): void;
}

export type SingleCpCommandTarget =
  CLIChargePointService | FacadeSingleCpTarget;

export type SingleCpProcessTarget =
  CLIChargePointService | SingleCpRuntimeTarget;

export interface SingleCpCommandOps {
  connect(): Promise<void>;
  disconnect(options?: DisconnectCommandOptions): Promise<void>;
  reset(): Promise<void>;
  getStatus(): Promise<ChargePointStatus>;
  /** `tagId` absent: drawn from the idTag pool, as the daemon does (#299). */
  startTransaction(
    connectorId: number,
    tagId: string | undefined,
    options?: StartTransactionCommandOptions,
  ): Promise<StartTransactionOutcome | void>;
  setAutoTrafficConfig(
    connectorId: number,
    config: AutoTrafficConfig,
  ): Promise<void>;
  getAutoTrafficConfig(connectorId: number): Promise<AutoTrafficConfig>;
  stopTransaction(
    connectorId: number,
    options?: StopTransactionCommandOptions,
  ): Promise<void>;
  sendTransactionUpdate(
    connectorId: number,
    options: TransactionUpdateOptions,
  ): Promise<void>;
  /** #488: an EV-side disconnect on `connectorId`. */
  evDisconnected(connectorId: number): Promise<void>;
  /** #453: a cable was plugged into the EV side of `connectorId`. */
  evPlugIn(connectorId: number): Promise<void>;
  /** #453: the EV asks for energy (`true`) or stops asking (`false`). */
  evSetReady(connectorId: number, ready: boolean): Promise<void>;
  setMeterValue(connectorId: number, value: number): Promise<void>;
  sendMeterValue(
    connectorId: number,
    context?: MeterReadingContext,
  ): Promise<void>;
  sendHeartbeat(): Promise<void>;
  startHeartbeat(intervalSeconds: number): Promise<void>;
  stopHeartbeat(): Promise<void>;
  authorize(
    tagId: string | undefined,
    idTokenType?: IdTokenTypeName,
  ): Promise<void>;
  sendDataTransfer(
    vendorId: string,
    messageId?: string,
    data?: DataTransferData,
  ): Promise<DataTransferResult>;
  sendOcppCall(request: OcppCallRequest): Promise<OcppCallOutcome>;
  sendOcppSend(request: OcppSendRequest): Promise<OcppSendOutcome>;
  sendRawFrame(request: RawFrameRequest): Promise<RawFrameOutcome>;
  /** #1090: block until an event or scenario state matches. */
  waitFor(request: WaitForRequest): Promise<WaitForResult>;
  /** #1091: resolve when the wire is quiet. */
  waitQuiet(request: WaitQuietRequest): Promise<WaitQuietResult>;
  setResponseOverride(
    request: ResponseOverrideRequest,
  ): Promise<{ action: string; mode: string }>;
  clearResponseOverrides(action?: string): Promise<number>;
  sendCallResultError(
    request: CallResultErrorRequest,
  ): Promise<CallResultErrorOutcome>;
  get15118EVCertificate(
    request: Get15118EVCertificateRequest,
  ): Promise<Get15118EVCertificateResult>;
  getAuthorizationCache(): Promise<AuthorizationCacheView>;
  seedAuthorizationCache(
    entries: readonly AuthorizationCacheSeedEntry[],
  ): Promise<number>;
  clearAuthorizationCache(): Promise<boolean>;
  updateConnectorStatus(
    connectorId: number,
    status: OCPPStatus,
    opts?: StatusNotificationOptions,
  ): Promise<void>;
  sendDiagnosticsStatusNotification(status: DiagnosticsStatus): Promise<void>;
  sendFirmwareStatusNotification(
    status: FirmwareStatus,
    requestId?: number,
  ): Promise<void>;
  sendLogStatusNotification(
    status: UploadLogStatus,
    requestId?: number,
  ): Promise<void>;
  sendSecurityEventNotification(type: string, techInfo?: string): Promise<void>;
  sendSignCertificate(csr?: string): Promise<void>;
  getScenarioTemplates(): Promise<ReadonlyArray<ScenarioTemplateInfo>>;
  loadScenarioTemplate(
    templateId: string,
    connectorId: number,
    evSettings?: Partial<EVSettings>,
  ): Promise<string>;
  loadScenario(
    connectorId: number,
    definition: ScenarioDefinition,
  ): Promise<string>;
  listScenarios(connectorId: number): Promise<
    ReadonlyArray<{
      readonly scenarioId: string;
      readonly name: string;
      readonly active: boolean;
    }>
  >;
  runScenario(
    connectorId: number,
    scenarioId: string,
    options?: ScenarioStartOptions,
  ): Promise<void>;
  runScenarioFile(
    connectorId: number,
    filePath: string,
    options?: Pick<ScenarioStartOptions, "strict">,
  ): Promise<{ scenarioId: string }>;
  runScenarioTemplate(
    connectorId: number,
    templateId: string,
    evSettings?: Partial<EVSettings>,
    options?: {
      readonly strict?: boolean;
      readonly once?: boolean;
      readonly maxDurationSeconds?: number;
    },
  ): Promise<{ scenarioId: string }>;
  getScenarioStatus(
    connectorId: number,
    scenarioId: string,
  ): Promise<ScenarioExecutionContext | null>;
  getScenarioReport(
    connectorId: number,
    scenarioId: string,
    runId?: string,
  ): Promise<ScenarioRunResult | null>;
  getScenario(
    connectorId: number,
    scenarioId: string,
  ): Promise<ScenarioDefinition | null>;
  stopScenario(connectorId: number, scenarioId: string): Promise<void>;
  resetScenario(connectorId: number, scenarioId: string): Promise<void>;
  stepScenario(
    connectorId: number,
    scenarioId: string,
    force?: boolean,
  ): Promise<void>;
  extendScenarioWait(
    connectorId: number,
    scenarioId: string,
    seconds: number,
  ): Promise<void>;
  retryScenarioWait(connectorId: number, scenarioId: string): Promise<void>;
  continueScenarioWait(connectorId: number, scenarioId: string): Promise<void>;
  stopAllScenarios(connectorId: number): Promise<void>;
  removeScenario(connectorId: number, scenarioId: string): Promise<boolean>;
  setEVSettings(connectorId: number, settings: EVSettingsPatch): Promise<void>;
  getEVSettings(connectorId: number): Promise<EVSettings | null>;
  setAutoMeterValueConfig(
    connectorId: number,
    config: AutoMeterValueConfig,
  ): Promise<void>;
  getAutoMeterValueConfig(
    connectorId: number,
  ): Promise<AutoMeterValueConfig | null>;
  setAutoResetToAvailable(connectorId: number, enabled: boolean): Promise<void>;
  setConnectorMode(connectorId: number, mode: ScenarioMode): Promise<void>;
  setConnectorSoc(connectorId: number, soc: number | null): Promise<void>;
  setConnectorSocMeterSync(
    connectorId: number,
    enabled: boolean,
  ): Promise<void>;
  getChargingProfiles(
    connectorId: number,
  ): Promise<ReadonlyArray<ActiveChargingProfile>>;
  removeConnector(connectorId: number): Promise<boolean>;
  getStateHistory(options?: HistoryOptions): Promise<StateHistoryEntry[]>;
}

export function getSingleCpCommandOps(
  target: SingleCpCommandTarget,
): SingleCpCommandOps {
  if (isFacadeSingleCpTarget(target)) {
    return facadeCommandOps(target);
  }
  return legacyCommandOps(target);
}

export function getSingleCpEventSource(
  target: SingleCpProcessTarget,
): Pick<CLIChargePointService, "onEvent"> {
  return isSingleCpRuntimeTarget(target) ? target.eventSource : target;
}

export function cleanupSingleCpTarget(target: SingleCpProcessTarget): void {
  if (isSingleCpRuntimeTarget(target)) {
    target.cleanup();
    return;
  }
  target.cleanup();
}

function isSingleCpRuntimeTarget(
  target: SingleCpProcessTarget,
): target is SingleCpRuntimeTarget {
  return (
    isFacadeSingleCpTarget(target) &&
    "eventSource" in target &&
    typeof target.cleanup === "function"
  );
}

function isFacadeSingleCpTarget(
  target: SingleCpCommandTarget,
): target is FacadeSingleCpTarget {
  return (
    typeof target === "object" &&
    target !== null &&
    "chargePointService" in target &&
    "cpId" in target
  );
}

function legacyCommandOps(service: CLIChargePointService): SingleCpCommandOps {
  return {
    connect: () => service.connect(),
    disconnect: async (options) => {
      if (options?.stopTransactions === true) {
        throw new Error(
          "disconnect stopTransactions needs a daemon-backed charge point",
        );
      }
      service.disconnect();
    },
    reset: async () => {
      service.reset();
    },
    getStatus: async () => service.getStatus(),
    startTransaction: async (connectorId, tagId, options) => {
      return service.startTransaction(
        connectorId,
        service.resolveIdTag(tagId, connectorId),
        options,
      );
    },
    setAutoTrafficConfig: async (connectorId, config) => {
      service.setAutoTrafficConfig(connectorId, config);
    },
    getAutoTrafficConfig: async (connectorId) =>
      service.getAutoTrafficConfig(connectorId),
    stopTransaction: async (connectorId, options) => {
      service.stopTransaction(connectorId, options);
    },
    sendTransactionUpdate: async (connectorId, options) => {
      service.sendTransactionUpdate(connectorId, options);
    },
    evDisconnected: async (connectorId) => {
      service.evDisconnected(connectorId);
    },
    evPlugIn: async (connectorId) => {
      service.evPlugIn(connectorId);
    },
    evSetReady: async (connectorId, ready) => {
      service.evSetReady(connectorId, ready);
    },
    setMeterValue: async (connectorId, value) => {
      service.setMeterValue(connectorId, value);
    },
    sendMeterValue: async (connectorId, context) => {
      service.sendMeterValue(connectorId, context);
    },
    sendHeartbeat: async () => {
      service.sendHeartbeat();
    },
    startHeartbeat: async (intervalSeconds) => {
      service.startHeartbeat(intervalSeconds);
    },
    stopHeartbeat: async () => {
      service.stopHeartbeat();
    },
    authorize: async (tagId, idTokenType) => {
      service.authorize(service.resolveIdTag(tagId), idTokenType);
    },
    sendDataTransfer: (vendorId, messageId, data) =>
      service.sendDataTransfer(vendorId, messageId, data),
    sendOcppCall: (request) => service.sendOcppCall(request),
    sendOcppSend: (request) => service.sendOcppSend(request),
    sendRawFrame: (request) => service.sendRawFrame(request),
    waitFor: (request) => service.waitFor(request),
    waitQuiet: (request) => service.waitQuiet(request),
    setResponseOverride: (request) => service.setResponseOverride(request),
    clearResponseOverrides: (action) => service.clearResponseOverrides(action),
    sendCallResultError: (request) => service.sendCallResultError(request),
    get15118EVCertificate: (request) => service.get15118EVCertificate(request),
    getAuthorizationCache: async () => service.getAuthorizationCache(),
    seedAuthorizationCache: async (entries) =>
      service.seedAuthorizationCache(entries),
    clearAuthorizationCache: async () => service.clearAuthorizationCache(),
    updateConnectorStatus: async (connectorId, status, opts) => {
      service.updateConnectorStatus(connectorId, status, opts);
    },
    sendDiagnosticsStatusNotification: async (status) => {
      service.sendDiagnosticsStatusNotification(status);
    },
    sendFirmwareStatusNotification: async (status, requestId) => {
      service.sendFirmwareStatusNotification(status, requestId);
    },
    sendLogStatusNotification: async (status, requestId) => {
      service.sendLogStatusNotification(status, requestId);
    },
    sendSecurityEventNotification: (type, techInfo) =>
      service.sendSecurityEventNotification(type, techInfo),
    sendSignCertificate: (csr) => service.sendSignCertificate(csr),
    getScenarioTemplates: async () => service.getScenarioTemplates(),
    loadScenarioTemplate: async (templateId, connectorId, evSettings) =>
      service.loadScenarioTemplate(templateId, connectorId, evSettings),
    loadScenario: async (connectorId, definition) =>
      service.loadScenario(connectorId, definition),
    listScenarios: async (connectorId) => service.listScenarios(connectorId),
    runScenario: async (connectorId, scenarioId, options) => {
      const { awaitArmed, ...runOptions } = options ?? {};
      service.runScenario(
        connectorId,
        scenarioId,
        runOptions.strict === undefined ? undefined : runOptions,
      );
      if (awaitArmed) await service.waitForScenarioArmed(scenarioId);
    },
    runScenarioFile: async (connectorId, filePath, options) => {
      const definition = JSON.parse(
        fs.readFileSync(filePath, "utf-8"),
      ) as ScenarioDefinition;
      // Refuse before loading: `runScenario` would refuse too, but only after
      // `loadScenario` had replaced the installed definition.
      if (service.isScenarioRunning(definition.id)) {
        throw new Error(`Scenario ${definition.id} is already running`);
      }
      requireRunnable(definition.id, definition);
      const scenarioId = service.loadScenario(connectorId, definition);
      service.runScenario(
        connectorId,
        scenarioId,
        options?.strict === undefined ? undefined : { strict: options.strict },
      );
      return { scenarioId };
    },
    runScenarioTemplate: async (
      connectorId,
      templateId,
      evSettings,
      options,
    ) => {
      // Same as RegistryChargePointService.runScenarioTemplate (#318, #352):
      // gate out of the way, one explicit start with the caller's options.
      const scenarioId = service.loadScenarioTemplate(
        templateId,
        connectorId,
        evSettings,
        {
          autoStart: false,
          ...(options?.once ? { enabled: false } : {}),
          ...(options?.maxDurationSeconds === undefined
            ? {}
            : { maxDurationSeconds: options.maxDurationSeconds }),
        },
      );
      if (options?.strict === undefined) {
        service.runScenario(connectorId, scenarioId);
      } else {
        service.runScenario(connectorId, scenarioId, {
          strict: options.strict,
        });
      }
      return { scenarioId };
    },
    getScenarioStatus: async (connectorId, scenarioId) =>
      service.getScenarioStatus(connectorId, scenarioId),
    getScenarioReport: async (connectorId, scenarioId, runId) =>
      service.getScenarioReport(connectorId, scenarioId, runId),
    getScenario: async (connectorId, scenarioId) =>
      service.getScenario(connectorId, scenarioId),
    stopScenario: async (connectorId, scenarioId) => {
      service.stopScenario(connectorId, scenarioId);
    },
    resetScenario: async (connectorId, scenarioId) => {
      service.resetScenario(connectorId, scenarioId);
    },
    stepScenario: async (connectorId, scenarioId, force) => {
      service.stepScenario(connectorId, scenarioId, force);
    },
    extendScenarioWait: async (connectorId, scenarioId, seconds) => {
      service.extendScenarioWait(connectorId, scenarioId, seconds);
    },
    retryScenarioWait: async (connectorId, scenarioId) => {
      service.retryScenarioWait(connectorId, scenarioId);
    },
    continueScenarioWait: async (connectorId, scenarioId) => {
      service.continueScenarioWait(connectorId, scenarioId);
    },
    stopAllScenarios: async (connectorId) => {
      service.stopAllScenarios(connectorId);
    },
    removeScenario: async (connectorId, scenarioId) =>
      service.removeScenario(connectorId, scenarioId),
    setEVSettings: async (connectorId, settings) => {
      service.setEVSettings(connectorId, settings);
    },
    getEVSettings: async (connectorId) => service.getEVSettings(connectorId),
    setAutoMeterValueConfig: async (connectorId, config) => {
      service.setAutoMeterValueConfig(connectorId, config);
    },
    getAutoMeterValueConfig: async (connectorId) =>
      service.getAutoMeterValueConfig(connectorId),
    setAutoResetToAvailable: async (connectorId, enabled) => {
      service.setAutoResetToAvailable(connectorId, enabled);
    },
    setConnectorMode: async (connectorId, mode) => {
      service.setConnectorMode(connectorId, mode);
    },
    setConnectorSoc: async (connectorId, soc) => {
      service.setConnectorSoc(connectorId, soc);
    },
    setConnectorSocMeterSync: async (connectorId, enabled) => {
      service.setConnectorSocMeterSync(connectorId, enabled);
    },
    getChargingProfiles: async (connectorId) =>
      service.getChargingProfiles(connectorId),
    removeConnector: async (connectorId) =>
      service.removeConnector(connectorId),
    getStateHistory: async (options) => [...service.getStateHistory(options)],
  };
}

function facadeCommandOps(target: FacadeSingleCpTarget): SingleCpCommandOps {
  const service = target.chargePointService;
  const cpId = target.cpId;

  return {
    connect: () => service.connect(cpId),
    disconnect: (options) => facadeDisconnect(service, cpId, options),
    reset: () => service.reset(cpId),
    getStatus: async () => {
      const snapshot = await service.getChargePoint(cpId);
      if (!snapshot) throw new Error(`cpId not found: ${cpId}`);
      return snapshotToCliStatus(snapshot);
    },
    startTransaction: (connectorId, tagId, options) =>
      service.startTransaction(
        cpId,
        connectorId,
        facadeIdTag(service, cpId, tagId, connectorId),
        options,
      ),
    setAutoTrafficConfig: (connectorId, config) =>
      service.setAutoTrafficConfig(cpId, connectorId, config),
    getAutoTrafficConfig: async (connectorId) =>
      (await service.getAutoTrafficConfig(cpId, connectorId)) ?? {
        ...defaultAutoTrafficConfig,
      },
    stopTransaction: (connectorId, options) =>
      service.stopTransaction(cpId, connectorId, options),
    sendTransactionUpdate: (connectorId, options) =>
      service.sendTransactionUpdate(cpId, connectorId, options),
    evDisconnected: (connectorId) => service.evDisconnected(cpId, connectorId),
    evPlugIn: (connectorId) => service.evPlugIn(cpId, connectorId),
    evSetReady: (connectorId, ready) =>
      service.evSetReady(cpId, connectorId, ready),
    setMeterValue: (connectorId, value) =>
      service.setMeterValue(cpId, connectorId, value),
    sendMeterValue: (connectorId, context) =>
      service.sendMeterValue(cpId, connectorId, context),
    sendHeartbeat: () => service.sendHeartbeat(cpId),
    startHeartbeat: (intervalSeconds) =>
      service.startHeartbeat(cpId, intervalSeconds),
    stopHeartbeat: () => service.stopHeartbeat(cpId),
    authorize: (tagId, idTokenType) =>
      service.authorize(cpId, facadeIdTag(service, cpId, tagId), idTokenType),
    sendDataTransfer: (vendorId, messageId, data) =>
      service.sendDataTransfer(cpId, vendorId, messageId, data),
    sendOcppCall: (request) => service.sendOcppCall(cpId, request),
    sendOcppSend: (request) => service.sendOcppSend(cpId, request),
    sendRawFrame: (request) => service.sendRawFrame(cpId, request),
    // Only the daemon's registry service implements the waits (#1090, #1091);
    // they are not part of the web console's ChargePointService port.
    waitFor: (request) => requireWaits(service).waitFor(cpId, request),
    waitQuiet: (request) => requireWaits(service).waitQuiet(cpId, request),
    setResponseOverride: (request) =>
      service.setResponseOverride(cpId, request),
    clearResponseOverrides: (action) =>
      service.clearResponseOverrides(cpId, action),
    sendCallResultError: (request) =>
      service.sendCallResultError(cpId, request),
    get15118EVCertificate: (request) =>
      service.get15118EVCertificate(cpId, request),
    getAuthorizationCache: () => service.getAuthorizationCache(cpId),
    seedAuthorizationCache: (entries) =>
      service.seedAuthorizationCache(cpId, entries),
    clearAuthorizationCache: () => service.clearAuthorizationCache(cpId),
    updateConnectorStatus: (connectorId, status, opts) =>
      service.sendStatusNotification(cpId, connectorId, status, opts),
    sendDiagnosticsStatusNotification: (status) =>
      service.sendDiagnosticsStatusNotification(cpId, status),
    sendFirmwareStatusNotification: (status, requestId) =>
      requestId === undefined
        ? service.sendFirmwareStatusNotification(cpId, status)
        : service.sendFirmwareStatusNotification(cpId, status, requestId),
    sendLogStatusNotification: (status, requestId) =>
      service.sendLogStatusNotification(cpId, status, requestId),
    sendSecurityEventNotification: (type, techInfo) =>
      service.sendSecurityEventNotification(cpId, type, techInfo),
    sendSignCertificate: (csr) => service.sendSignCertificate(cpId, csr),
    getScenarioTemplates: () => service.getScenarioTemplates(),
    loadScenarioTemplate: async (templateId, connectorId, evSettings) => {
      const result = await service.loadScenarioTemplate(
        cpId,
        templateId,
        connectorId,
        evSettings,
      );
      return result.scenarioId;
    },
    loadScenario: async (connectorId, definition) => {
      const result = await service.loadScenario(cpId, connectorId, definition);
      return result.scenarioId;
    },
    listScenarios: (connectorId) => service.listScenarios(cpId, connectorId),
    runScenario: (connectorId, scenarioId, options) =>
      facadeRunScenario(service, cpId, connectorId, scenarioId, options),
    runScenarioFile: (connectorId, filePath, options) =>
      service.runScenarioFile(cpId, filePath, {
        connectorId,
        ...(options?.strict === undefined ? {} : { strict: options.strict }),
      }),
    runScenarioTemplate: (connectorId, templateId, evSettings, options) =>
      service.runScenarioTemplate(cpId, templateId, {
        connectorId,
        evSettings,
        ...(options?.strict === undefined ? {} : { strict: options.strict }),
        ...(options?.once === undefined ? {} : { once: options.once }),
        ...(options?.maxDurationSeconds === undefined
          ? {}
          : { maxDurationSeconds: options.maxDurationSeconds }),
      }),
    getScenarioStatus: (connectorId, scenarioId) =>
      service.getScenarioStatus(cpId, connectorId, scenarioId),
    getScenarioReport: (connectorId, scenarioId, runId) =>
      service.getScenarioReport(cpId, connectorId, scenarioId, runId),
    getScenario: (connectorId, scenarioId) =>
      service.getScenario(cpId, connectorId, scenarioId),
    stopScenario: (connectorId, scenarioId) =>
      service.stopScenario(cpId, connectorId, scenarioId),
    resetScenario: (connectorId, scenarioId) =>
      service.resetScenario(cpId, connectorId, scenarioId),
    stepScenario: (connectorId, scenarioId, force) =>
      service.stepScenario(cpId, connectorId, scenarioId, force),
    extendScenarioWait: (connectorId, scenarioId, seconds) =>
      service.extendScenarioWait(cpId, connectorId, scenarioId, seconds),
    retryScenarioWait: (connectorId, scenarioId) =>
      service.retryScenarioWait(cpId, connectorId, scenarioId),
    continueScenarioWait: (connectorId, scenarioId) =>
      service.continueScenarioWait(cpId, connectorId, scenarioId),
    stopAllScenarios: (connectorId) =>
      service.stopAllScenarios(cpId, connectorId),
    removeScenario: async (connectorId, scenarioId) => {
      const before = await service.listScenarios(cpId, connectorId);
      await service.removeScenario(cpId, connectorId, scenarioId);
      const after = await service.listScenarios(cpId, connectorId);
      return (
        before.some((scenario) => scenario.scenarioId === scenarioId) &&
        !after.some((scenario) => scenario.scenarioId === scenarioId)
      );
    },
    setEVSettings: (connectorId, settings) =>
      service.setEVSettings(cpId, connectorId, settings),
    getEVSettings: (connectorId) => service.getEVSettings(cpId, connectorId),
    setAutoMeterValueConfig: (connectorId, config) =>
      service.setAutoMeterValueConfig(cpId, connectorId, config),
    getAutoMeterValueConfig: (connectorId) =>
      service.getAutoMeterValueConfig(cpId, connectorId),
    setAutoResetToAvailable: (connectorId, enabled) =>
      service.setAutoResetToAvailable(cpId, connectorId, enabled),
    setConnectorMode: (connectorId, mode) =>
      service.setConnectorMode(cpId, connectorId, mode),
    setConnectorSoc: (connectorId, soc) =>
      service.setConnectorSoc(cpId, connectorId, soc),
    setConnectorSocMeterSync: (connectorId, enabled) =>
      service.setConnectorSocMeterSync(cpId, connectorId, enabled),
    getChargingProfiles: (connectorId) =>
      service.getChargingProfiles(cpId, connectorId),
    removeConnector: async (connectorId) => {
      const before = await service.getChargePoint(cpId);
      await service.removeConnector(cpId, connectorId);
      const after = await service.getChargePoint(cpId);
      return (
        before?.connectors.some((connector) => connector.id === connectorId) ===
          true &&
        after?.connectors.some((connector) => connector.id === connectorId) !==
          true
      );
    },
    getStateHistory: (options) => service.getStateHistory(cpId, options),
  };
}

function snapshotToCliStatus(snapshot: ChargePointSnapshot): ChargePointStatus {
  return {
    id: snapshot.id,
    status: snapshot.status,
    error: snapshot.error,
    connectors: snapshot.connectors.map((connector) => ({
      id: connector.id,
      status: connector.status,
      availability: connector.availability,
      meterValue: connector.meterValue,
      transactionId: connector.transactionId,
      soc: connector.soc,
      mode: connector.mode,
      autoResetToAvailable: connector.autoResetToAvailable,
      autoMeterValueConfig: connector.autoMeterValueConfig as Record<
        string,
        unknown
      > | null,
      evSettings: connector.evSettings as Record<string, unknown> | null,
      chargingProfile: connector.chargingProfile as Record<
        string,
        unknown
      > | null,
      chargingProfiles: connector.chargingProfiles as unknown as ReadonlyArray<
        Record<string, unknown>
      >,
      transactionStartTime:
        connector.transactionStartTime?.toISOString() ?? null,
      transactionTagId: connector.transactionTagId,
      transactionBatteryCapacityKwh: connector.transactionBatteryCapacityKwh,
      evConnection: connector.evConnection,
      ...(connector.tariffCost ? { tariffCost: connector.tariffCost } : {}),
    })),
    heartbeat: snapshot.heartbeat,
    config: snapshot.config
      ? {
          wsUrl: snapshot.config.wsUrl,
          connectors: snapshot.config.connectors,
          vendor: snapshot.config.vendor,
          model: snapshot.config.model,
          basicAuth: snapshot.config.basicAuth,
          centralSystemUrl: snapshot.config.centralSystemUrl,
          soapCallbackUrl: snapshot.config.soapCallbackUrl,
          soapPath: snapshot.config.soapPath,
          securityProfile: snapshot.config.securityProfile,
          cpoName: snapshot.config.cpoName,
          txUpdatedMeterValues: snapshot.config.txUpdatedMeterValues,
          inboundValidation: snapshot.config.inboundValidation,
          reservationAuthorizeIdTag: snapshot.config.reservationAuthorizeIdTag,
          meterValueDecimalSeparator:
            snapshot.config.meterValueDecimalSeparator,
          emptyMeterValues: snapshot.config.emptyMeterValues,
          capabilityProfile: snapshot.config.capabilityProfile,
          chargerCapabilities: snapshot.config.chargerCapabilities,
          topology: snapshot.config.topology,
          tlsCaPath: snapshot.config.tlsCaPath,
          tlsCertPath: snapshot.config.tlsCertPath,
          tlsKeyPath: snapshot.config.tlsKeyPath,
          ocppVersion: snapshot.config.ocppVersion,
          bootNotification: snapshot.config.bootNotification,
        }
      : undefined,
  };
}
