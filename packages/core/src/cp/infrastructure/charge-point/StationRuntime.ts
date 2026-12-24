import type { OcppSecurityProfile } from "@ocpp-cp-simulator/contracts/securityProfile";
import { parsePersistedEngineState } from "../../application/engine/ChargerState";
import type {
  AutoMeterValueSetting,
  BasicAuthSettings,
  ChargePoint,
  ChargePointSimulationOptions,
  ChargePointTransportOptions,
} from "../../domain/charge-point/ChargePoint";
import type { ChargePointServiceFactories } from "../../domain/charge-point/ChargePointDeps";
import type { Database } from "../../domain/persistence/Database";
import type { ConnectorRuntimeSnapshot } from "../../domain/persistence/ConnectorRuntimeRepository";
import { RepositoryStationStore } from "../../domain/persistence/RepositoryStationStore";
import { memoryRepositories } from "../../domain/persistence/memoryRepositories";
import type { ChargePointRepositories } from "../../domain/persistence/ChargePointRepositories";
import { createChargePointRepositories } from "../persistence/createChargePointRepositories";
import { writeImport } from "../persistence/importSnapshot";
import {
  applyRestore,
  planRestore,
  type RestoreOptions,
  type RestoreReport,
} from "../../domain/persistence/restoreSnapshot";
import type { StationSnapshot } from "../../../station-kernel/snapshot";
import type { OcppTlsOptions } from "../../domain/transport/ConnectionSecurity";
import type { BootNotification } from "../../domain/types/OcppTypes";
import { createChargePoint } from "./createChargePoint";

/**
 * What a station is, whichever host builds it (M12, ARCH-04): the arguments
 * `createChargePoint` has always taken, as one object.
 */
export interface StationDefinition {
  readonly id: string;
  readonly bootNotification: BootNotification;
  readonly connectors: number;
  /** The base URL; the transport appends the id (or, for SOAP, the Central
   *  System URL as configured). */
  readonly wsUrl: string;
  readonly basicAuth: BasicAuthSettings | null;
  readonly autoMeterValue?: AutoMeterValueSetting | null;
  readonly extraWsHeaders?: Record<string, string>;
  readonly extraWsSubprotocols?: ReadonlyArray<string>;
  readonly ocppVersion?: string;
  readonly transport?: ChargePointTransportOptions;
  readonly securityProfile?: OcppSecurityProfile;
  readonly authorizationKey?: string;
  readonly cpoName?: string;
  readonly tls?: OcppTlsOptions;
}

/**
 * What the host brings: the things that differ between a daemon, a browser tab
 * and a load runner, and nothing the station decides itself.
 */
export interface StationParts {
  /** The state database; absent or `null` keeps the state in memory. */
  readonly database?: Database | null;
  /** The clock and the random seed (a time scale, a seeded run). */
  readonly simulation?: ChargePointSimulationOptions;
  /** Replacements for the default services (a load run drops the timeline). */
  readonly services?: Partial<ChargePointServiceFactories>;
  /** Where the station keeps its state, when not the tables of `database`.
   *  {@link StationRuntime.restore} uses memory ones for a station without a
   *  database. */
  readonly repositories?: ChargePointRepositories;
}

/**
 * One station with the stored state behind it: builds it from a definition,
 * reads back what a restart keeps, keeps the engine's state stored, takes and
 * puts back snapshots and tears the station down. The host wires everything
 * else (transport implementation, scenarios, forwarding of events).
 *
 * `ChargePoint` stays the public face; this is what the three hosts used to
 * write each for themselves.
 */
export class StationRuntime {
  /** Adopt a station built another way (a test rig); hosts use {@link build}. */
  constructor(readonly chargePoint: ChargePoint) {}

  static build(
    definition: StationDefinition,
    parts: StationParts = {},
  ): StationRuntime {
    return new StationRuntime(
      createChargePoint(
        definition.id,
        definition.bootNotification,
        definition.connectors,
        definition.wsUrl,
        definition.basicAuth,
        definition.autoMeterValue ?? null,
        parts.database ?? null,
        definition.extraWsHeaders ?? {},
        definition.extraWsSubprotocols ?? [],
        definition.ocppVersion,
        definition.transport ?? {},
        definition.securityProfile,
        definition.authorizationKey,
        definition.cpoName,
        definition.tls,
        parts.simulation ?? {},
        parts.services ?? {},
        parts.repositories,
      ),
    );
  }

  /**
   * Put the stored runtime of every connector back, as a restart finds it. No
   * event is emitted, so nothing is sent before the connection is up. Returns
   * the snapshots that were applied, by connector id (the host reads what is
   * its own in them, such as a scenario position).
   */
  readBackConnectors(): Map<number, ConnectorRuntimeSnapshot> {
    const restored = new Map<number, ConnectorRuntimeSnapshot>();
    const { stationStore } = this.chargePoint;
    for (const [id, connector] of this.chargePoint.connectors) {
      const stored = stationStore.loadConnector(id);
      if (!stored) continue;
      connector.restoreRuntimeSnapshot(stored);
      restored.set(id, stored);
    }
    return restored;
  }

  /** Put the stored state of the engine back; false when none is stored (or
   *  this build cannot read it). Before behaviors load, so they adopt it. */
  readBackEngine(): boolean {
    const saved = parsePersistedEngineState(
      this.chargePoint.stationStore.loadEngine(),
    );
    if (!saved) return false;
    this.chargePoint.engine.restoreState(saved);
    return true;
  }

  /**
   * Read the engine's stored state back and keep it stored from now on: the
   * row is written whenever what survives a rebuild changes. Stopped by
   * {@link dispose}.
   */
  keepEngineState(): void {
    const { stationStore: store, engine } = this.chargePoint;
    this.readBackEngine();
    // Normalized after the read, so an untouched engine writes nothing.
    let lastSaved = JSON.stringify(engine.persistable());
    engine.onPersist(() => {
      const next = engine.persistable();
      const text = JSON.stringify(next);
      if (text === lastSaved) return;
      store.changed({ slice: "engine", state: next });
      lastSaved = text;
    });
  }

  /** The station as a snapshot; secrets stay out unless asked for. */
  snapshot(includeSecrets = false): StationSnapshot {
    return this.chargePoint.snapshot(includeSecrets);
  }

  /**
   * Build the station a snapshot describes. Restoring is building: a station
   * that is already running has loaded its local list, cache, modem,
   * configuration, monitors and outbox, and would go on with those (and write
   * them back over what a restore put in the rows), so there is no way to put
   * a snapshot into one. Instead: the snapshot is read and checked whole (a
   * refusal changes nothing), the station's rows are cleared and written in
   * one transaction (rows the snapshot has nothing for do not survive), and
   * only then the station is built over them and read back as after a
   * restart. What a restart loses is lost here too and named in the report.
   *
   * A station without a database restores into repositories held in memory,
   * the same way (the rows it reads back are the ones the restore wrote). Any
   * station that exists under this id must be disposed by the caller first.
   */
  static restore(
    definition: StationDefinition,
    parts: StationParts,
    value: unknown,
    options: RestoreOptions = {},
  ): { runtime: StationRuntime; report: RestoreReport } {
    const plan = planRestore(
      value,
      definition.ocppVersion ?? "OCPP-1.6J",
      options,
    );
    const database = parts.database ?? null;
    const repositories =
      parts.repositories ??
      (database
        ? createChargePointRepositories(definition.id, database)
        : memoryRepositories());
    const prepared = {
      cpId: definition.id,
      plan,
      store: new RepositoryStationStore(repositories, definition.id),
    };
    if (database) writeImport(database, prepared);
    else applyRestore(prepared.store, plan);
    const runtime = StationRuntime.build(definition, {
      ...parts,
      repositories,
    });
    runtime.readBackConnectors();
    runtime.readBackEngine();
    return { runtime, report: plan.report };
  }

  /**
   * Tear the station down. `permanent`: it is gone for good, only its timers
   * and listeners are released (the host closes the connection). Otherwise it
   * is being replaced or the process stops: the monitors and the renewed
   * certificate wait go first and the connection is closed, so the teardown
   * does not re-arm them. In both cases the engine stops writing its row
   * before the rest goes, so the station that takes over owns the row.
   */
  dispose(permanent = false): void {
    if (!permanent) {
      // #538: the periodic monitors keep their timers offline. Stopped
      // first, so the disconnect does not re-arm them on an instance that is
      // about to be replaced.
      this.chargePoint.stopMonitoring();
      // #537: a manual disconnect keeps the renewed certificate wait, but
      // this instance is being replaced or the process is stopping: its wait,
      // store listener and in-memory keys go too.
      this.chargePoint.releaseRenewedClientCertificate();
      this.chargePoint.disconnect();
    }
    // The engine of a discarded instance stops with it: its `main` loops,
    // hooks and open exchanges would run on beside the replacement, and its
    // persist listener would keep overwriting the `engine_state` row the
    // replacement owns now (or bring back the row of a station that is gone
    // for good). The row itself stays.
    this.chargePoint.engine.onPersist(null);
    // The rest of the terminal teardown: a disconnect keeps the transaction's
    // periodic MeterValues sampler and other station timers going offline
    // (§3.7), and on a discarded instance they would queue rows under the id
    // the replacement owns. Persisted rows stay; only this instance's timers
    // and listeners go.
    this.chargePoint.dispose();
  }
}
