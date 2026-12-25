import { NoopAuthorizationCacheRepository } from "./AuthorizationCacheRepository";
import { NoopCertificateRepository } from "./CertificateRepository";
import type { ChargePointRepositories } from "./ChargePointRepositories";
import { InMemoryConfigurationOverrideRepository } from "./ConfigurationOverrideRepository";
import { NoopConnectorRuntimeRepository } from "./ConnectorRuntimeRepository";
import { NoopConnectorSettingsRepository } from "./ConnectorSettingsRepository";
import { NoopDisplayMessageRepository } from "./DisplayMessageRepository";
import { NoopEngineStateRepository } from "./EngineStateRepository";
import { NoopLocalAuthListRepository } from "./LocalAuthListRepository";
import { NoopModemRepository } from "./ModemRepository";
import { NoopPendingMessageRepository } from "./PendingMessageRepository";
import { RepositoryStationStore } from "./RepositoryStationStore";
import type { StationStore } from "./StationStore";
import { NoopVariableMonitorRepository } from "./VariableMonitorRepository";

/** The repositories of a charge point without a database: state is kept in
 *  memory only (the configuration overrides in a map, so a rebuild can carry
 *  them over). */
export function noDatabaseRepositories(): ChargePointRepositories {
  return {
    authorizationCache: new NoopAuthorizationCacheRepository(),
    certificates: new NoopCertificateRepository(),
    configuration: new InMemoryConfigurationOverrideRepository(),
    connectorRuntime: new NoopConnectorRuntimeRepository(),
    connectorSettings: new NoopConnectorSettingsRepository(),
    displayMessages: new NoopDisplayMessageRepository(),
    engineState: new NoopEngineStateRepository(),
    localAuthList: new NoopLocalAuthListRepository(),
    modem: new NoopModemRepository(),
    pendingMessages: new NoopPendingMessageRepository(),
    variableMonitors: new NoopVariableMonitorRepository(),
  };
}

/** A store that keeps nothing beyond the process: the default of a window
 *  built on its own. */
export function noDatabaseStationStore(): StationStore {
  return new RepositoryStationStore(noDatabaseRepositories(), "");
}

/** The no-database store with some repositories replaced, for tests of a
 *  window over one table. */
export function stationStoreWith(
  repositories: Partial<ChargePointRepositories>,
): StationStore {
  return new RepositoryStationStore(
    { ...noDatabaseRepositories(), ...repositories },
    "",
  );
}
