import type { ChargePointRepositories } from "../../domain/persistence/ChargePointRepositories";
import { noDatabaseRepositories } from "../../domain/persistence/noDatabaseRepositories";
import type { Database } from "../../domain/persistence/Database";
import { SqliteAuthorizationCacheRepository } from "./SqliteAuthorizationCacheRepository";
import { SqliteCertificateRepository } from "./SqliteCertificateRepository";
import { SqliteConfigurationOverrideRepository } from "./SqliteConfigurationOverrideRepository";
import { SqliteConnectorRuntimeRepository } from "./SqliteConnectorRuntimeRepository";
import { SqliteConnectorSettingsRepository } from "./SqliteConnectorSettingsRepository";
import { SqliteEngineStateRepository } from "./SqliteEngineStateRepository";
import { SqliteLocalAuthListRepository } from "./SqliteLocalAuthListRepository";
import { SqliteModemRepository } from "./SqliteModemRepository";
import { SqlitePendingMessageRepository } from "./SqlitePendingMessageRepository";
import { SqliteVariableMonitorRepository } from "./SqliteVariableMonitorRepository";
import { SqliteDisplayMessageRepository } from "./SqliteDisplayMessageRepository";

/** The repositories of charge point `cpId` (#878): its rows on `database`,
 *  or no-op stores without one (state kept in memory only). */
export function createChargePointRepositories(
  cpId: string,
  database: Database | null,
): ChargePointRepositories {
  if (!database) return noDatabaseRepositories();
  return {
    authorizationCache: new SqliteAuthorizationCacheRepository(cpId, database),
    certificates: new SqliteCertificateRepository(cpId, database),
    configuration: new SqliteConfigurationOverrideRepository(cpId, database),
    connectorRuntime: new SqliteConnectorRuntimeRepository(database),
    connectorSettings: new SqliteConnectorSettingsRepository(cpId, database),
    engineState: new SqliteEngineStateRepository(database),
    localAuthList: new SqliteLocalAuthListRepository(cpId, database),
    modem: new SqliteModemRepository(cpId, database),
    pendingMessages: new SqlitePendingMessageRepository(cpId, database),
    variableMonitors: new SqliteVariableMonitorRepository(cpId, database),
    displayMessages: new SqliteDisplayMessageRepository(cpId, database),
  };
}
