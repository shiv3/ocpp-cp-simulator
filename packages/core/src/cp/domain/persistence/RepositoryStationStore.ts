import type { DisplayMessage } from "../../../station-kernel/displayMessages";
import type { ChargePointRepositories } from "./ChargePointRepositories";
import type { ConnectorRuntimeSnapshot } from "./ConnectorRuntimeRepository";
import type { StoredPendingMessage } from "./PendingMessageRepository";
import type { OCPPAvailability } from "../types/OcppTypes";
import type { StoredConfigurationOverride } from "./ConfigurationOverrideRepository";
import type {
  StationChange,
  StationStore,
  StoredMonitoring,
  StoredStation,
} from "./StationStore";

/**
 * {@link StationStore} over the per-slice repositories of one charge point
 * (the existing tables, no change to them). A write goes to the repository of
 * its slice at the moment the window tells the store, as the window used to
 * call it.
 */
export class RepositoryStationStore implements StationStore {
  /** `cpId` keys the rows of the tables that hold several stations. */
  constructor(
    private readonly repositories: ChargePointRepositories,
    private readonly cpId: string,
  ) {}

  load(): StoredStation {
    const { repositories: r } = this;
    return {
      localAuthList: attempt(
        "Failed to load the local authorization list:",
        () => r.localAuthList.load(),
        null,
      ),
      authorizationCache: attempt(
        "Failed to load the authorization cache:",
        () => r.authorizationCache.loadAll(),
        [],
      ),
      modem: attempt("Failed to load the modem:", () => r.modem.load(), null),
      configuration: this.overrides(),
    };
  }

  loadDisplayMessages(): DisplayMessage[] {
    return attempt(
      "Failed to load the display messages:",
      () => this.repositories.displayMessages.load(),
      [],
    );
  }

  loadMonitoring(): StoredMonitoring {
    const repository = this.repositories.variableMonitors;
    return {
      monitors: repository.load(),
      activeBase: repository.loadActiveBase(),
    };
  }

  override(key: string): string | null {
    return attempt(
      "Failed to read config override:",
      () => this.repositories.configuration.get(key),
      null,
    );
  }

  overrides(): StoredConfigurationOverride[] {
    return attempt(
      "Failed to load config overrides:",
      () => this.repositories.configuration.loadAll(),
      [],
    );
  }

  loadConnector(connectorId: number): ConnectorRuntimeSnapshot | null {
    return this.repositories.connectorRuntime.load(this.cpId, connectorId);
  }

  loadAvailability(connectorId: number): OCPPAvailability | null {
    return this.repositories.connectorSettings.loadAvailability(connectorId);
  }

  resetAvailabilityInForce(): void {
    this.repositories.connectorSettings.resetAvailabilityInForce();
  }

  loadEvseAvailability(connectorId: number): OCPPAvailability | null {
    return this.repositories.connectorSettings.loadEvseAvailability(
      connectorId,
    );
  }

  loadOutbox(): StoredPendingMessage[] {
    return this.repositories.pendingMessages.loadAll();
  }

  loadEngine(): unknown {
    return this.repositories.engineState.load(this.cpId);
  }

  changed(change: StationChange): void {
    const r = this.repositories;
    switch (change.slice) {
      case "localAuthList":
        if (change.state) r.localAuthList.save(change.state);
        else r.localAuthList.clear();
        return;
      case "authorizationCache":
        if ("upsert" in change) r.authorizationCache.upsert(change.upsert);
        else if ("delete" in change) r.authorizationCache.delete(change.delete);
        else r.authorizationCache.clear();
        return;
      case "connector":
        r.connectorRuntime.save(this.cpId, change.connectorId, change.runtime);
        return;
      case "connectorSettings":
        r.connectorSettings.saveAvailability(
          change.connectorId,
          change.availability,
        );
        if (change.evseAvailability) {
          r.connectorSettings.saveEvseAvailability(
            change.connectorId,
            change.evseAvailability,
          );
        }
        return;
      case "outbox":
        if ("insert" in change) r.pendingMessages.insert(change.insert);
        else if ("delete" in change) r.pendingMessages.delete(change.delete);
        else if ("attempts" in change) {
          r.pendingMessages.updateAttempts(
            change.attempts.messageId,
            change.attempts.count,
          );
        } else r.pendingMessages.clear();
        return;
      case "engine":
        r.engineState.save(this.cpId, change.state);
        return;
      case "modem":
        r.modem.save(change.document);
        return;
      case "configuration":
        r.configuration.save(change.key, change.value);
        return;
      case "displayMessages":
        if ("save" in change) r.displayMessages.save(change.save);
        else if ("delete" in change) r.displayMessages.delete(change.delete);
        else {
          for (const old of r.displayMessages.load()) {
            r.displayMessages.delete(old.id);
          }
          for (const message of change.replaceAll) {
            r.displayMessages.save(message);
          }
        }
        return;
      case "monitoring":
        if ("save" in change) r.variableMonitors.save(change.save);
        else if ("delete" in change) r.variableMonitors.delete(change.delete);
        else if ("base" in change)
          r.variableMonitors.saveActiveBase(change.base);
        else {
          r.variableMonitors.setTriggered(
            change.triggered.id,
            change.triggered.value,
          );
        }
        return;
    }
  }
}

/** `read()`, or `fallback` after reporting a failure the way the windows did. */
function attempt<T>(message: string, read: () => T, fallback: T): T {
  try {
    return read();
  } catch (err) {
    console.error(message, err);
    return fallback;
  }
}
