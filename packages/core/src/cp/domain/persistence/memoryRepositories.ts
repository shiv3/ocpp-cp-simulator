import type { AuthorizationCacheEntry } from "../auth/AuthorizationCache";
import type { LocalAuthListState } from "../../../station-kernel/localAuthList";
import type { MonitoringBase } from "../monitoring/MonitoringStore";
import type { VariableMonitor } from "../monitoring/VariableMonitor";
import type { OCPPAvailability } from "../types/OcppTypes";
import type { AuthorizationCacheRepository } from "./AuthorizationCacheRepository";
import type { ChargePointRepositories } from "./ChargePointRepositories";
import type {
  CertificateRepository,
  StoredCertificate,
} from "./CertificateRepository";
import { InMemoryConfigurationOverrideRepository } from "./ConfigurationOverrideRepository";
import type {
  ConnectorRuntimeRepository,
  ConnectorRuntimeSnapshot,
} from "./ConnectorRuntimeRepository";
import type { ConnectorSettingsRepository } from "./ConnectorSettingsRepository";
import type { EngineStateRepository } from "./EngineStateRepository";
import type { LocalAuthListRepository } from "./LocalAuthListRepository";
import type { ModemRepository } from "./ModemRepository";
import type {
  PendingMessageRepository,
  StoredPendingMessage,
} from "./PendingMessageRepository";
import type {
  PersistedMonitor,
  VariableMonitorRepository,
} from "./VariableMonitorRepository";

/**
 * The repositories of one charge point held in memory: what a station without
 * a state database restores into (M12) and then reads back from, exactly as
 * it would from tables. Lost with the process. A station that merely runs
 * without a database keeps the no-op ones, which store nothing.
 */
export function memoryRepositories(): ChargePointRepositories {
  return {
    authorizationCache: memoryAuthorizationCache(),
    certificates: memoryCertificates(),
    configuration: new InMemoryConfigurationOverrideRepository(),
    connectorRuntime: memoryConnectorRuntime(),
    connectorSettings: memoryConnectorSettings(),
    engineState: memoryEngineState(),
    localAuthList: memoryLocalAuthList(),
    modem: memoryModem(),
    pendingMessages: memoryPendingMessages(),
    variableMonitors: memoryVariableMonitors(),
  };
}

function memoryAuthorizationCache(): AuthorizationCacheRepository {
  const rows = new Map<string, AuthorizationCacheEntry>();
  const keyOf = (entry: AuthorizationCacheEntry) => entry.idToken;
  return {
    loadAll: () => [...rows.values()],
    upsert: (entry) => void rows.set(keyOf(entry), entry),
    delete: (idToken) => void rows.delete(idToken),
    clear: () => rows.clear(),
  };
}

function memoryCertificates(): CertificateRepository {
  const rows = new Map<number, StoredCertificate>();
  return {
    loadAll: () => [...rows.values()].sort((a, b) => a.seq - b.seq),
    insert: (certificate) => void rows.set(certificate.seq, certificate),
    delete: (seq) => void rows.delete(seq),
    clear: () => rows.clear(),
  };
}

function memoryConnectorRuntime(): ConnectorRuntimeRepository {
  const rows = new Map<string, ConnectorRuntimeSnapshot>();
  const key = (cpId: string, connectorId: number) => `${cpId}:${connectorId}`;
  return {
    load: (cpId, connectorId) => rows.get(key(cpId, connectorId)) ?? null,
    save: (cpId, connectorId, snapshot) =>
      void rows.set(key(cpId, connectorId), snapshot),
    delete: (cpId, connectorId) => void rows.delete(key(cpId, connectorId)),
    deleteByCpId: (cpId) => {
      for (const k of [...rows.keys()]) {
        if (k.startsWith(`${cpId}:`)) rows.delete(k);
      }
    },
  };
}

function memoryConnectorSettings(): ConnectorSettingsRepository {
  const rows = new Map<number, OCPPAvailability>();
  const evses = new Map<number, OCPPAvailability>();
  return {
    loadAvailability: (connectorId) => rows.get(connectorId) ?? null,
    saveAvailability: (connectorId, availability) =>
      void rows.set(connectorId, availability),
    loadEvseAvailability: (connectorId) => evses.get(connectorId) ?? null,
    saveEvseAvailability: (connectorId, availability) =>
      void evses.set(connectorId, availability),
  };
}

function memoryEngineState(): EngineStateRepository {
  const rows = new Map<string, unknown>();
  return {
    load: (cpId) => rows.get(cpId) ?? null,
    save: (cpId, state) => void rows.set(cpId, state),
  };
}

function memoryLocalAuthList(): LocalAuthListRepository {
  let state: LocalAuthListState | null = null;
  return {
    load: () => state,
    save: (next) => void (state = next),
    clear: () => void (state = null),
  };
}

function memoryModem(): ModemRepository {
  let document: string | null = null;
  return {
    load: () => document,
    save: (next) => void (document = next),
    delete: () => void (document = null),
  };
}

function memoryPendingMessages(): PendingMessageRepository {
  const rows = new Map<string, StoredPendingMessage>();
  return {
    loadAll: () =>
      [...rows.values()].sort(
        (a, b) =>
          (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt),
      ),
    insert: (message) => void rows.set(message.messageId, message),
    delete: (messageId) => void rows.delete(messageId),
    updateAttempts: (messageId, attempts) => {
      const row = rows.get(messageId);
      if (row) rows.set(messageId, { ...row, attempts });
    },
    clear: () => rows.clear(),
  };
}

function memoryVariableMonitors(): VariableMonitorRepository {
  const rows = new Map<number, PersistedMonitor>();
  let base: MonitoringBase | undefined;
  return {
    load: () => [...rows.values()].sort((a, b) => a.monitor.id - b.monitor.id),
    save: (monitor: VariableMonitor) =>
      void rows.set(monitor.id, {
        monitor,
        triggered: rows.get(monitor.id)?.triggered ?? false,
      }),
    loadActiveBase: () => base,
    saveActiveBase: (next) => void (base = next),
    setTriggered: (id, triggered) => {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, triggered });
    },
    delete: (id) => void rows.delete(id),
  };
}
