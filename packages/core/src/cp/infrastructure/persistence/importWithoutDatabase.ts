import { initialChargerState } from "../../application/engine/ChargerState";
import { PENDING_IDENTITY_OVERRIDE } from "../../domain/charge-point/chargePointIdentity";
import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import { NoopCertificateRepository } from "../../domain/persistence/CertificateRepository";
import type { ChargePointRepositories } from "../../domain/persistence/ChargePointRepositories";
import { InMemoryConfigurationOverrideRepository } from "../../domain/persistence/ConfigurationOverrideRepository";
import type { Database } from "../../domain/persistence/Database";
import { noDatabaseRepositories } from "../../domain/persistence/noDatabaseRepositories";
import { RepositoryStationStore } from "../../domain/persistence/RepositoryStationStore";
import type { RestorePlan } from "../../domain/persistence/restoreSnapshot";
import { createChargePointRepositories } from "./createChargePointRepositories";
import { clearStationRows, writeImport } from "./importSnapshot";

/** The engine state without what a loaded behavior has not used. */
function engineFacts(state: object): string {
  const { firmware, signedFirmware, log, diagnostics, behaviors } =
    state as ReturnType<typeof initialChargerState>;
  const used = Object.entries(behaviors).filter(
    ([, data]) => Object.keys(data).length > 0,
  );
  return JSON.stringify([firmware, signedFirmware, log, diagnostics, used]);
}

/**
 * Whether a station without a database holds what `stationHoldsState` finds in
 * the rows of one with a database. The preconfigured monitors of a new station
 * do not count, nor does an identity change that waits for the reboot.
 */
export function liveStationHoldsState(station: ChargePoint): boolean {
  const { station: document, engine, outbox } = station.snapshot(true);
  return (
    station.stationStore.hasRun ||
    Boolean(document.localAuthList) ||
    Object.keys(document.authorizationCache?.entries ?? {}).length > 0 ||
    station.stationStore
      .overrides()
      .some((row) => row.key !== PENDING_IDENTITY_OVERRIDE) ||
    (document.displayMessages?.length ?? 0) > 0 ||
    ((outbox?.data as unknown[] | undefined)?.length ?? 0) > 0 ||
    (engine !== null &&
      engineFacts(engine.data as object) !== engineFacts(initialChargerState()))
  );
}

function empty(scratch: Database, cpId: string): void {
  clearStationRows(scratch, cpId);
  scratch.run("DELETE FROM connector_settings WHERE cp_id = ?", [cpId]);
}

/** The stores a station is built over by an import without a database. */
export interface ImportedRepositories {
  readonly repositories: ChargePointRepositories;
  /** The station is up (or could not be built): it goes on with the stores of
   *  a station without a database, and `scratch` is empty again. */
  release(): void;
}

/**
 * Write `plan` into `scratch`, an in-memory database that holds nothing else,
 * with the code that writes it into a state database, and give the stores to
 * build the new station over. What the file does not cover comes from
 * `previous`, the station that is replaced: its certificates and an identity
 * change that waits for the reboot.
 */
export function importIntoScratch(
  scratch: Database,
  previous: ChargePoint,
  plan: RestorePlan,
): ImportedRepositories {
  const cpId = previous.id;
  const stored = createChargePointRepositories(cpId, scratch);
  const pending = previous.stationStore.override(PENDING_IDENTITY_OVERRIDE);
  const certificates = previous.certificateStore.storedCertificates();
  const configuration = new InMemoryConfigurationOverrideRepository();
  try {
    writeImport(scratch, {
      cpId,
      plan,
      store: new RepositoryStationStore(stored, cpId),
    });
    for (const { key, value } of stored.configuration.loadAll()) {
      configuration.save(key, value);
    }
  } catch (error) {
    empty(scratch, cpId);
    throw error;
  }
  if (pending !== null) configuration.save(PENDING_IDENTITY_OVERRIDE, pending);
  const rows = stored.connectorRuntime;
  const repositories: ChargePointRepositories = {
    ...stored,
    configuration,
    certificates: Object.assign(new NoopCertificateRepository(), {
      loadAll: () => certificates,
    }),
    // No row waits for a checkpoint: the scratch does not outlive the build.
    connectorRuntime: {
      checkpoints: null,
      load: (id, connectorId) => rows.load(id, connectorId),
      save: (id, connectorId, runtime) => rows.save(id, connectorId, runtime),
      delete: (id, connectorId) => rows.delete(id, connectorId),
      deleteByCpId: (id) => rows.deleteByCpId(id),
    },
  };
  return {
    repositories,
    release: () => {
      Object.assign(repositories, noDatabaseRepositories(), { configuration });
      empty(scratch, cpId);
    },
  };
}
