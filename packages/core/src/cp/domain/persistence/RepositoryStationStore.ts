import type { DisplayMessage } from "../../../station-kernel/displayMessages";
import type { ChargePointRepositories } from "./ChargePointRepositories";
import type {
  CheckpointedStore,
  ConnectorRuntimeSnapshot,
} from "./ConnectorRuntimeRepository";
import type { StoredPendingMessage } from "./PendingMessageRepository";
import type { OCPPAvailability } from "../types/OcppTypes";
import type { StoredConfigurationOverride } from "./ConfigurationOverrideRepository";
import type {
  StationChange,
  StationStore,
  StoredMonitoring,
  StoredStation,
} from "./StationStore";

/** A connector whose register moves by itself while it charges, and which
 *  computes that only when it is asked (`ImportIntegral`). */
export interface RunningRegister {
  readonly registerRun: object | null;
  /** Compute every second that passed. */
  catchUpRegister(): void;
}

/**
 * {@link StationStore} over the per-slice repositories of one charge point
 * (the existing tables, no change to them). A write goes to the repository of
 * its slice at the moment the window tells the store, as the window used to
 * call it. The exception is a connector whose register moved
 * ({@link connectorMoved}): its row waits for a checkpoint. Every other write
 * of the station and every read of the row is one, so neither shows a
 * register older than the rest.
 */
export class RepositoryStationStore implements StationStore, CheckpointedStore {
  /** The connectors whose row is behind memory, and how to read each. */
  private readonly behind = new Map<number, () => ConnectorRuntimeSnapshot>();
  private readonly watched = new Set<RunningRegister>();
  private closed = false;
  private ran = false;

  /** `cpId` keys the rows of the tables that hold several stations. */
  constructor(
    private readonly repositories: ChargePointRepositories,
    private readonly cpId: string,
  ) {}

  /**
   * Only the register or the SoC of a connector moved, which a charging one
   * does every second. The row is written at the next {@link checkpoint},
   * within a few seconds of wall time at the latest.
   */
  connectorMoved(
    connectorId: number,
    read: () => ConnectorRuntimeSnapshot,
  ): void {
    this.ran = true;
    const { checkpoints } = this.repositories.connectorRuntime;
    if (this.closed || !checkpoints) return;
    this.behind.set(connectorId, read);
    checkpoints.note(this);
  }

  /** A connector of a station without a database has run, or its modem was
   *  changed: with a database there would be a row. Only the import asks. */
  noteRun(): void {
    this.ran = true;
  }

  get hasRun(): boolean {
    return this.ran;
  }

  /** Ask `register` at every checkpoint whether it moved. Returns the way to
   *  stop. */
  watchConnector(register: RunningRegister): () => void {
    this.watched.add(register);
    return () => this.watched.delete(register);
  }

  /**
   * Write the rows that are behind memory. Called before every frame the
   * station writes, so that the CSMS never knows a register the database does
   * not. A failure is reported and the rows stay behind, to be tried again.
   */
  checkpoint(): void {
    this.catchUp();
    if (this.behind.size > 0) this.writeBehind();
  }

  private catchUp(): void {
    // Each that moved comes back through `connectorMoved`.
    for (const register of this.watched) register.catchUpRegister();
  }

  /** A register that runs is behind again as soon as time passes. */
  private expectNext(): void {
    const { checkpoints } = this.repositories.connectorRuntime;
    if (this.closed || !checkpoints) return;
    for (const { registerRun } of this.watched) {
      if (registerRun) return checkpoints.note(this);
    }
  }

  writeBehind(): () => void {
    this.catchUp();
    const rows = [...this.behind];
    this.behind.clear();
    this.repositories.connectorRuntime.checkpoints?.settled(this);
    for (const [connectorId, read] of rows) {
      try {
        this.repositories.connectorRuntime.save(this.cpId, connectorId, read());
      } catch (err) {
        console.warn(
          `[state] failed to store connector ${this.cpId}:${connectorId}:`,
          err,
        );
        this.connectorMoved(connectorId, read);
      }
    }
    this.expectNext();
    return () => {
      for (const [connectorId, read] of rows) {
        this.connectorMoved(connectorId, read);
      }
    };
  }

  /** This store's station is gone or replaced: the rows belong to someone else
   *  from here on, so nothing is written late (a scenario run ends a moment
   *  after the station it ran on). */
  close(): void {
    this.closed = true;
    this.behind.clear();
    this.repositories.connectorRuntime.checkpoints?.settled(this);
  }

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
    this.checkpoint();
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
    if (this.closed) return;
    const r = this.repositories;
    if (change.slice === "connector") this.behind.delete(change.connectorId);
    this.checkpoint();
    if (change.slice === "connector") this.expectNext();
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
        try {
          r.connectorRuntime.save(
            this.cpId,
            change.connectorId,
            change.runtime,
          );
        } catch (err) {
          // The register may never move again: the next checkpoint tries again.
          this.connectorMoved(change.connectorId, () => change.runtime);
          throw err;
        }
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
        this.ran = true;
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
