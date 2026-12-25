import type { AuthorizationCacheRepository } from "./AuthorizationCacheRepository";
import type { CertificateRepository } from "./CertificateRepository";
import type { ConfigurationOverrideRepository } from "./ConfigurationOverrideRepository";
import type { ConnectorRuntimeRepository } from "./ConnectorRuntimeRepository";
import type { ConnectorSettingsRepository } from "./ConnectorSettingsRepository";
import type { EngineStateRepository } from "./EngineStateRepository";
import type { LocalAuthListRepository } from "./LocalAuthListRepository";
import type { ModemRepository } from "./ModemRepository";
import type { PendingMessageRepository } from "./PendingMessageRepository";
import type { VariableMonitorRepository } from "./VariableMonitorRepository";
import type { DisplayMessageRepository } from "./DisplayMessageRepository";

/**
 * The stores one charge point persists its own state through (#878), each
 * bound to that charge point. `infrastructure/persistence/
 * createChargePointRepositories` builds them on the charge point's database,
 * or as no-ops without one; the charge point hands each to the domain object
 * that owns the state.
 */
export interface ChargePointRepositories {
  /** The Authorization Cache entries (`authorization_cache`). */
  readonly authorizationCache: AuthorizationCacheRepository;
  /** The installed roots and signed chains (`certificates`). */
  readonly certificates: CertificateRepository;
  /** The configuration overrides (`configuration`). */
  readonly configuration: ConfigurationOverrideRepository;
  /** The connectors' runtime rows (`connector_runtime`); keyed by charge
   *  point id, which the store passes. */
  readonly connectorRuntime: ConnectorRuntimeRepository;
  /** Per-connector availability (`connector_settings`). */
  readonly connectorSettings: ConnectorSettingsRepository;
  /** The charger engine's state (`engine_state`); keyed by charge point id,
   *  which the store passes. */
  readonly engineState: EngineStateRepository;
  /** The local authorization list and its version (`local_auth_list`, D3). */
  readonly localAuthList: LocalAuthListRepository;
  /** The cellular modem and SIM state (`kv` row `modem:<cpId>`, #928). */
  readonly modem: ModemRepository;
  /** The undelivered transaction-related messages (`pending_messages`),
   *  read by the message handler's queue. */
  readonly pendingMessages: PendingMessageRepository;
  /** The OCPP 2.x variable monitors (`variable_monitors`). */
  readonly variableMonitors: VariableMonitorRepository;
  /** The OCPP 2.x display messages (`display_messages`). */
  readonly displayMessages: DisplayMessageRepository;
}
