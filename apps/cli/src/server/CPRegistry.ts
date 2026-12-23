import { CLIChargePointService } from "../service";
import type { SessionSettledInfo } from "../service";
import type {
  Behavior,
  JsonObject,
} from "@ocpp-cp-simulator/contracts/behavior";
import { BehaviorLibrary } from "../behavior/BehaviorLibrary";
import type { ChargePointInitOptions } from "../types";
import type { AutoTrafficConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import type { EventBus } from "./eventBus";
import { SqliteModemRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/SqliteModemRepository";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { NetworkSimManager } from "./NetworkSimManager";
import {
  matchesLabelSelector,
  type Labels,
} from "@ocpp-cp-simulator/contracts/labels";
import type { ScenarioRunRepository } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioRunRepository";
import { createScenarioRunRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/createScenarioRunRepository";
import type { ChargingSessionRepository } from "@ocpp-cp-simulator/core/cp/domain/persistence/ChargingSessionRepository";
import { createChargingSessionRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/createChargingSessionRepository";
import {
  InMemoryScenarioRepository,
  type ScenarioRepository,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioRepository";
import { createScenarioRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/createScenarioRepository";
import { replaceBehaviorsEverywhere } from "./registry/behaviors";
import {
  applyPendingIdentitiesFromDatabase,
  renameIdentity,
  wireIdentityRename,
  type IdentityRenameContext,
} from "./registry/identityRename";
import {
  applyPendingCsmsUrlsFromDatabase,
  armProbation,
  wireCsmsUrlChange,
  type CsmsUrlChangeContext,
} from "./registry/csmsUrlChange";
import {
  notifyInitChange,
  notifyRegistryMembership,
  notifySessionSettled,
} from "./registry/notify";
import {
  checkFit,
  prepareInit,
  withDerivedSoapCallback,
} from "./registry/initPrep";
import {
  persistBootNotification,
  persistCreate,
  persistRemove,
  persistSecurityCredentials,
} from "./registry/persistence";
import { restoreFromDatabase, type RestoreContext } from "./registry/restore";
import { labelsColumn, preserveOmittedInit } from "./registry/rowMapping";

/**
 * `updated`: a registered charge point's config changed — rebuilt by
 * `update()`, or relabelled in place by `setLabels` (#446). Without it a
 * subscriber only learnt of a config change when the status happened to move,
 * so a list kept showing the old labels of a charge point that stayed offline.
 */
export type RegistryMembershipChange = "added" | "removed" | "updated";

export interface RegistryMembershipEvent {
  readonly change: RegistryMembershipChange;
  readonly cpId: string;
  readonly service: CLIChargePointService;
}

export type RegistryMembershipSink = (event: RegistryMembershipEvent) => void;

/** #314: "something that could hold a reload back on this charge point has
 *  actually cleared" — a scenario run wound up, or a transaction was dropped. */
export type SessionSettledSink = (
  cpId: string,
  info: SessionSettledInfo,
) => void;

interface CPRegistryOptions {
  readonly allowInsecureTlsKeyPerms?: boolean;
  /**
   * Daemon-wide SOAP public base (`--soap-public-base-url`, or the origin of
   * the `--soap-tunnel`). A SOAP charge point instantiated without a callback
   * URL gets one derived from it — see ChargePointInitOptions.soapCallbackUrlDerived.
   */
  readonly soapPublicBaseUrl?: string | null;
  /** Default `<soapPath>` for that derivation; a charge point's own wins. */
  readonly soapPath?: string;
  /**
   * The behaviors (`--behavior`) this registry's charge points select from,
   * by id. A charge point without a `behaviors` list runs all of them, in
   * load order. The same module instance serves every charge point; a
   * behavior keeps its state in `ctx.state`, never at module scope.
   */
  readonly behaviors?: BehaviorLibrary | readonly Behavior[];
}

export class CPRegistry {
  private readonly services = new Map<string, CLIChargePointService>();
  private readonly unsubscribes = new Map<string, () => void>();
  private readonly registrySinks = new Set<RegistryMembershipSink>();
  /** #314: fired whenever the set of live charge points, or the init options
   *  behind one, changes. `--watch` uses it to keep its watched-file set in
   *  step without every mutation path having to know the watcher exists. */
  private readonly initChangeSinks = new Set<() => void>();
  /** #314: fan-in of every live service's `onSessionSettled`, so a fleet-wide
   *  listener subscribes once instead of tracking memberships. */
  private readonly runSettledSinks = new Set<SessionSettledSink>();
  private networkSimManager: NetworkSimManager | null = null;
  /** #388: one run history for the whole daemon, so `scenario.runs.list` can
   *  span charge points without `--state-db` too. */
  readonly scenarioRuns: ScenarioRunRepository;
  /** #447: one session history for the whole daemon, so it outlives a
   *  `cp.update` rebuild without `--state-db` too. */
  readonly chargingSessions: ChargingSessionRepository;
  /** #495: one scenario-definition store for the whole daemon, read by the
   *  RPC layer and written by every charge point, so a definition saved over
   *  RPC (the Library included) or loaded by a charge point is there to read
   *  back without `--state-db` too. */
  readonly scenarioDefinitions: ScenarioRepository;
  /** The loaded behaviors; a charge point selects from it by id. */
  readonly library: BehaviorLibrary;
  /**
   * The `behaviors` column of a restored row whose in-memory selection is
   * smaller than what is stored (an id this run did not load, a behavior the
   * station cannot run). A rebuild that does not name a selection writes this
   * back, so a run with fewer files does not shrink the stored selection.
   */
  private readonly storedSelection = new Map<string, string | null>();
  /**
   * The raw `behavior_params` column of the same rows, kept and written back
   * under the same rule as {@link storedSelection}: the params of a behavior
   * this run did not load are not lost with the selection that names it.
   */
  private readonly storedParams = new Map<string, string | null>();

  constructor(
    private readonly bus: EventBus,
    /** Shared daemon DB threaded into every CLIChargePointService we
     *  create. `null` keeps everything in-memory (no `--state-db`). */
    private readonly database: Database | null = null,
    readonly options: CPRegistryOptions = {},
    /**
     * Optional so every existing caller keeps working; when present, a
     * restored charge point resumes the background traffic it was configured
     * with (#300).
     */
    private readonly connectorSettingsRepository?: {
      loadAutoTrafficConfig(
        cpId: string,
        connectorId: number,
      ): Promise<AutoTrafficConfig | null>;
    },
  ) {
    this.library =
      options.behaviors instanceof BehaviorLibrary
        ? options.behaviors
        : BehaviorLibrary.of(options.behaviors ?? []);
    this.library.onReplace((behaviors) =>
      replaceBehaviorsEverywhere(this.services, behaviors),
    );
    this.scenarioRuns = createScenarioRunRepository(database);
    this.chargingSessions = createChargingSessionRepository(database);
    this.scenarioDefinitions = createScenarioRepository(database);
  }

  /** `state.reset` without `--state-db`: drop the in-memory definitions,
   *  Library included, as `resetSimulatorState` empties the table. */
  clearScenarioDefinitions(): void {
    if (this.scenarioDefinitions instanceof InMemoryScenarioRepository) {
      this.scenarioDefinitions.clear();
    }
  }

  /** True when a SOAP charge point may be created without a callback URL. */
  canDeriveSoapCallbackUrl(): boolean {
    return Boolean(this.options.soapPublicBaseUrl);
  }

  setNetworkSimManager(manager: NetworkSimManager): void {
    this.networkSimManager = manager;
  }

  getNetworkSimManager(): NetworkSimManager {
    if (!this.networkSimManager) {
      throw new Error("NetworkSimManager not initialized");
    }
    return this.networkSimManager;
  }

  /** Get all live WebSocket (non-SOAP) CP IDs. Used by NetworkSimManager
   *  to filter which CPs get fan-out config updates. */
  liveWsCpIds(): string[] {
    return [...this.services.values()]
      .filter((svc) => !svc.isSoapChargePoint())
      .map((svc) => svc.getInit().cpId);
  }

  /**
   * Re-create every CP recorded in the `charge_points` table. Called once
   * at daemon start (before any CLI bootstrap / HTTP create) so a restart
   * with the same --state-db comes back with all the operator's
   * previously-registered CPs.
   *
   * Each restored CP is also auto-connected to its CSMS — otherwise the
   * CSMS would see the CP as gone after the restart (no BootNotification,
   * no StatusNotification). connect() throws nothing; the WebSocket
   * layer takes care of retry/backoff if the CSMS is briefly down.
   *
   * Idempotent: rows with cp_ids we've already instantiated are skipped.
   * Returns the list of restored cpIds for logging.
   */
  /**
   * Re-create every persisted charge point.
   *
   * `opts.connect` defaults to true, which is what every caller but the daemon
   * bootstrap wants. The bootstrap passes `false` and dials separately with
   * {@link connectRestored}, because a restored charge point's persisted
   * connect-triggered scenarios auto-start as soon as its boot gate opens — and
   * if `--watch` has not re-established that scenario's watch by then, the
   * charge point runs the graph as it was when the daemon stopped rather than
   * as the file reads now, with the reload deferred behind the stale run it
   * just started (#314).
   */
  restoreFromDatabase(opts: { connect?: boolean } = {}): string[] {
    // #924: a restart is a reboot, so pending identities apply first.
    applyPendingIdentitiesFromDatabase(this.identityRenameContext());
    // #569: and so do pending CSMS URLs, each on probation once restored.
    const switched = applyPendingCsmsUrlsFromDatabase(this.database);
    const restored = restoreFromDatabase(this.restoreContext(), opts);
    for (const [cpId, fallbackUrl] of switched) {
      const svc = this.services.get(cpId);
      if (svc)
        armProbation(this.csmsUrlChangeContext(), cpId, svc, fallbackUrl);
    }
    return restored;
  }

  private csmsUrlChangeContext(): CsmsUrlChangeContext {
    return {
      database: this.database,
      services: this.services,
      rebuild: (init, configurationOverrides) =>
        this.update(init, { configurationOverrides }),
    };
  }

  private restoreContext(): RestoreContext {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const registry = this;
    return {
      database: this.database,
      library: this.library,
      services: this.services,
      unsubscribes: this.unsubscribes,
      storedSelection: this.storedSelection,
      storedParams: this.storedParams,
      options: this.options,
      connectorSettingsRepository: this.connectorSettingsRepository,
      get networkSimManager() {
        return registry.networkSimManager;
      },
      canDeriveSoapCallbackUrl: () => this.canDeriveSoapCallbackUrl(),
      instantiate: (init, opts) => this.instantiate(init, opts),
      connectRestored: (cpIds) => this.connectRestored(cpIds),
    };
  }

  private identityRenameContext(): IdentityRenameContext {
    return {
      ...this.restoreContext(),
      scenarioRuns: this.scenarioRuns,
      chargingSessions: this.chargingSessions,
      scenarioDefinitions: this.scenarioDefinitions,
      prepareInit: (init) => this.prepareInit(init),
      instantiate: (init, opts) => this.instantiate(init, opts),
      notifyRegistryMembership: (event) => this.notifyRegistryMembership(event),
      notifyInitChange: () => this.notifyInitChange(),
    };
  }

  /** Rename a charge point (#924). @see renameIdentity in registry/identityRename */
  renameIdentity(oldId: string, newId: string): CLIChargePointService {
    return renameIdentity(this.identityRenameContext(), oldId, newId);
  }

  /**
   * Dial the charge points {@link restoreFromDatabase} rebuilt.
   *
   * Split out so the daemon can re-establish file watches first: the moment a
   * restored charge point's boot gate opens, a persisted connect-triggered
   * scenario starts, and it must start from the file as it reads now (#314).
   */
  connectRestored(cpIds: readonly string[]): void {
    for (const cpId of cpIds) {
      this.services
        .get(cpId)
        ?.connect()
        .catch((err) => {
          console.error(
            `[CPRegistry] auto-connect failed for restored CP "${cpId}":`,
            err,
          );
        });
    }
  }

  has(cpId: string): boolean {
    return this.services.has(cpId);
  }

  get(cpId: string): CLIChargePointService | undefined {
    return this.services.get(cpId);
  }

  list(): ReadonlyArray<string> {
    return [...this.services.keys()];
  }

  /** #470: the ids whose labels match `selector`, read from each charge
   *  point's init so picking a group builds no status snapshot. */
  selectByLabels(selector: Labels | undefined): string[] {
    return [...this.services]
      .filter(([, svc]) => matchesLabelSelector(svc.getInit().labels, selector))
      .map(([cpId]) => cpId);
  }

  onRegistryMembership(handler: RegistryMembershipSink): () => void {
    this.registrySinks.add(handler);
    return () => {
      this.registrySinks.delete(handler);
    };
  }

  /**
   * Subscribe to "the init options of some charge point changed" (#314).
   *
   * Deliberately separate from {@link onRegistryMembership}: that channel
   * carries the new service to wire subscribers, while this one only says
   * "re-read the inits". `update()` replaces a charge point's whole init block —
   * including `idTagFile` — and a watcher that missed it would keep watching
   * the old file and report success. The handler takes no argument; it is a "re-read me" ping,
   * and the subscriber walks the registry itself.
   */
  onInitChange(handler: () => void): () => void {
    this.initChangeSinks.add(handler);
    return () => {
      this.initChangeSinks.delete(handler);
    };
  }

  /**
   * Subscribe to "a reload gate has opened" across the whole fleet (#314).
   *
   * The bus's lifecycle events all announce the end of something from inside
   * the code that is ending it, while the state they announce is still set —
   * `scenario_completed` with the executor still registered,
   * `transaction_stopped` before the transaction is cleared — so none of them
   * can be used to decide that a charge point is free to be mutated. This
   * forwards each service's post-clear hook instead.
   */
  onSessionSettled(handler: SessionSettledSink): () => void {
    this.runSettledSinks.add(handler);
    return () => {
      this.runSettledSinks.delete(handler);
    };
  }

  private notifySessionSettled(cpId: string, info: SessionSettledInfo): void {
    notifySessionSettled(this.runSettledSinks, cpId, info);
  }

  /**
   * Swap the idTag pool of a live charge point, and re-persist it (#314).
   *
   * Safe to apply mid-transaction, unlike a scenario reload: the pool is drawn
   * from once per session, so a transaction already under way keeps the tag it
   * started with and only the next draw sees the new list.
   *
   * Returns `false` when the charge point is gone or was created without a
   * pool at all — there is nothing to replace, and inventing one here would
   * make a `--watch` daemon behave differently from a plain `cp.create`.
   */
  applyIdTagReload(cpId: string, tags: readonly string[]): boolean {
    const svc = this.services.get(cpId);
    if (!svc) return false;
    // Asked without mutating, so the write below can come first.
    if (!svc.canReplaceIdTags(tags)) return false;
    // Persisted *before* the live pool is touched, deliberately (#314). The
    // caller reports the outcome of this call, so a write that throws
    // (SQLITE_BUSY, a full disk) must leave the daemon exactly as it was —
    // otherwise `rejected` is announced while the new tags are in force and a
    // restart quietly reverts them: the event, the running daemon and the
    // stored state would all disagree.
    //
    // Persist-first rather than mutate-then-roll-back on purpose. Both keep the
    // two in step at rest, but a rollback exposes a window in which a
    // concurrent draw can present a tag that is not durable; ordering it this
    // way means no reader ever sees one.
    this.database?.run("UPDATE charge_points SET id_tags = ? WHERE cp_id = ?", [
      JSON.stringify(tags),
      cpId,
    ]);
    return svc.replaceIdTags(tags);
  }

  /**
   * Replace a charge point's labels in place (#446) — the relabel path that
   * does not rebuild it, unlike {@link update}: the connection, transactions
   * and scenarios are untouched. Persisted before the live service changes,
   * like `applyIdTagReload`, so a failed write leaves the daemon as it was.
   * Returns `false` when no such charge point is registered.
   */
  setLabels(cpId: string, labels: Labels): boolean {
    const svc = this.services.get(cpId);
    if (!svc) return false;
    this.database?.run("UPDATE charge_points SET labels = ? WHERE cp_id = ?", [
      labelsColumn(labels),
      cpId,
    ]);
    svc.setLabels(labels);
    this.notifyRegistryMembership({ change: "updated", cpId, service: svc });
    return true;
  }

  /**
   * Change which loaded behaviors a charge point runs, in place: the ones no
   * longer selected are unloaded, the newly selected ones are loaded after
   * those already running. `undefined` selects every loaded behavior. Persisted
   * before the live service changes. Throws {@link UnknownBehaviorError}
   * (naming the loaded ids) for an id that is not loaded, before anything
   * changes. Returns the ids the charge point runs now, or `null` when no such
   * charge point is registered.
   */
  setBehaviors(
    cpId: string,
    ids: readonly string[] | undefined,
    params?: Readonly<Record<string, JsonObject>>,
  ): string[] | null {
    const svc = this.services.get(cpId);
    if (!svc) return null;
    const wanted = this.library.select(ids);
    // Nothing is written until the station has shown it can run the selection:
    // the version checks first, then the params, then the live change, then
    // the row.
    checkFit(svc.getInit().ocppVersion, wanted);
    this.library.checkParams(wanted, params);
    svc.setBehaviors(wanted, ids, params);
    this.database?.run(
      "UPDATE charge_points SET behaviors = ?, behavior_params = ? WHERE cp_id = ?",
      [
        ids ? JSON.stringify(ids) : null,
        params && Object.keys(params).length > 0
          ? JSON.stringify(params)
          : null,
        cpId,
      ],
    );
    this.storedSelection.delete(cpId);
    this.storedParams.delete(cpId);
    this.notifyRegistryMembership({ change: "updated", cpId, service: svc });
    return svc.behaviorIds();
  }

  /**
   * Attach an already-constructed single-CP service to the registry without
   * persisting, preparing, or seeding it. Standalone CLI mode uses this to
   * preserve the legacy `CLIChargePointService.fromOptions` bootstrap while
   * exposing that one CP through the RegistryChargePointService facade.
   */
  registerExisting(service: CLIChargePointService): CLIChargePointService {
    const init = service.getInit();
    if (this.services.has(init.cpId)) {
      throw new Error(`cpId already exists: ${init.cpId}`);
    }
    const unsub = service.onEvent((evt) => this.bus.publish(init.cpId, evt));
    const unsubSettled = service.onSessionSettled((info) =>
      this.notifySessionSettled(init.cpId, info),
    );
    this.services.set(init.cpId, service);
    this.unsubscribes.set(init.cpId, () => {
      unsub();
      unsubSettled();
    });
    this.notifyInitChange();
    this.notifyRegistryMembership({
      change: "added",
      cpId: init.cpId,
      service,
    });
    return service;
  }

  /**
   * Create + register a brand-new CP. Pass `opts.seedDefault: false` to
   * skip the auto-seeded Essential CP Behavior template — used by the
   * CLI bootstrap path when the operator supplied their own --scenario /
   * --scenario-template / --scenario-template-file, so the two don't
   * race for the connector's auto-start slot.
   */
  create(
    init: ChargePointInitOptions,
    opts: { seedDefault?: boolean } = {},
  ): CLIChargePointService {
    if (this.services.has(init.cpId)) {
      throw new Error(`cpId already exists: ${init.cpId}`);
    }
    const preparedInit = this.prepareInit(init);
    // A removed station's stored selection does not follow its id.
    this.storedSelection.delete(init.cpId);
    this.storedParams.delete(init.cpId);
    this.persistCreate(preparedInit);
    let svc: CLIChargePointService;
    try {
      svc = this.instantiate(preparedInit);
    } catch (error) {
      // The row was written a line ago and this id did not exist: take it back.
      this.persistRemove(preparedInit.cpId);
      throw error;
    }
    // Attach network simulation config before seeding so scenarios
    // run with faults applied.
    if (this.networkSimManager) {
      this.networkSimManager.onCpCreated(preparedInit.cpId);
    }
    // Restore path (restoreFromDatabase) calls instantiate() directly and
    // skips this seed — that path rehydrates whatever scenarios the
    // operator had, so we don't override an explicitly-cleared slot with
    // the default after a daemon restart.
    if (opts.seedDefault !== false) {
      svc.seedDefaultScenarios("essential-cp-behavior");
    }
    this.notifyRegistryMembership({
      change: "added",
      cpId: preparedInit.cpId,
      service: svc,
    });
    return svc;
  }

  /**
   * Replace an existing CP's in-memory service with one built from `init`.
   * Used by the "edit CP" flow in the web console: the existing OCPP
   * WebSocket is closed (via cleanup), the persisted row is updated
   * in-place, and a fresh CLIChargePointService is constructed with the
   * new wsUrl / vendor / etc. Scenarios persisted under the same `cp_id`
   * survive because `persistRemove` is NOT called — we update the row,
   * we don't delete it. The caller is expected to follow up with
   * `svc.connect()` so the new config takes effect.
   */
  update(
    init: ChargePointInitOptions,
    {
      configurationOverrides,
    }: {
      /** #569: the configuration of the replaced station, carried over
       *  when there is no state database. */
      configurationOverrides?: { key: string; value: string }[];
    } = {},
  ): CLIChargePointService {
    const existing = this.services.get(init.cpId);
    if (!existing) {
      throw new Error(`cpId not found: ${init.cpId}`);
    }
    const mergedInit = preserveOmittedInit(existing.getInit(), init);
    const preparedInit = this.prepareInit(mergedInit);
    // Snapshot the existing in-memory scenarios BEFORE cleanup wipes
    // them. Without --state-db there's no `scenarios` table to rehydrate
    // from, so `restoreScenariosFromDatabase` returns 0 and the operator
    // loses every seeded / hand-loaded scenario each time they touch
    // the CP's Edit form. With --state-db, restoreScenariosFromDatabase
    // covers it too; the snapshot is still safe to feed in because
    // loadScenario is an upsert keyed on scenario.id.
    const scenarioSnapshot = existing.snapshotScenarios();
    // Without a state database nothing else carries `ctx.state` across the
    // rebuild; with one, the new service reads it back from the row.
    const engineState = this.database
      ? undefined
      : existing.engineStateSnapshot();
    const previousInit = existing.getInit();
    const previousColumn = this.storedSelection.get(init.cpId);
    const previousParamsColumn = this.storedParams.get(init.cpId);
    // Find out before the old station is closed: a selection this engine
    // refuses must leave the station connected and as it was.
    existing.assertBehaviorsLoadable(
      this.library.select(preparedInit.behaviors),
    );
    existing.cleanup();
    this.unsubscribes.get(init.cpId)?.();
    this.unsubscribes.delete(init.cpId);
    this.services.delete(init.cpId);
    // A rebuild that does not name a selection keeps the stored one, even when
    // this run holds fewer behaviors than it lists.
    const keepStored =
      init.behaviors === undefined && previousColumn !== undefined;
    // The params follow the selection: kept from the row unless the request
    // names new ones.
    this.persistCreate(
      preparedInit,
      keepStored ? previousColumn : undefined,
      keepStored && init.behaviorParams === undefined
        ? previousParamsColumn
        : undefined,
    ); // ON CONFLICT UPDATE — leaves scenarios intact
    let svc: CLIChargePointService;
    try {
      svc = this.instantiate(preparedInit, {
        engineState,
        configurationOverrides,
      });
    } catch (error) {
      // The new configuration cannot run: put the old station back, row and
      // service, rather than leave the id gone.
      // The SOAP callback URL the daemon derived is not the operator's: it
      // goes back to the row as absent, like on any other write (#183).
      const stored = previousInit.soapCallbackUrlDerived
        ? {
            ...previousInit,
            soapCallbackUrl: undefined,
            soapCallbackUrlDerived: undefined,
          }
        : previousInit;
      this.persistCreate(stored, previousColumn, previousParamsColumn);
      const back = this.instantiate(previousInit, {
        engineState,
        configurationOverrides,
      });
      // Everything the success path restores: the old station comes back whole.
      this.networkSimManager?.onCpCreated(previousInit.cpId);
      back.restoreScenariosFromDatabase();
      for (const { connectorId, definition } of scenarioSnapshot) {
        try {
          back.loadScenario(connectorId, definition);
        } catch {
          // It loaded before; the original error is the one to report.
        }
      }
      throw error;
    }
    if (!keepStored) {
      this.storedSelection.delete(init.cpId);
      this.storedParams.delete(init.cpId);
    } else if (init.behaviorParams !== undefined) {
      this.storedParams.delete(init.cpId);
    }
    // Attach network simulation config so the re-created CP gets its faults.
    if (this.networkSimManager) {
      this.networkSimManager.onCpCreated(preparedInit.cpId);
    }
    // Re-attach scenarios that the previous instance had loaded so the
    // re-created service picks up the same set without the operator
    // having to reload them.
    svc.restoreScenariosFromDatabase();
    for (const { connectorId, definition } of scenarioSnapshot) {
      try {
        svc.loadScenario(connectorId, definition);
      } catch (err) {
        console.warn(
          `[CPRegistry] Failed to re-attach scenario ${definition.id} to ${preparedInit.cpId}/connector ${connectorId} during update:`,
          err,
        );
      }
    }
    // #314: `instantiate` already pinged, but that was *before* the scenarios
    // came back, so a subscriber that inspects them (the `--watch` drain) saw a
    // charge point with none. Ping again now the rebuild is actually complete;
    // `syncFromRegistry` is idempotent, so the extra ping costs nothing.
    this.notifyInitChange();
    this.notifyRegistryMembership({
      change: "updated",
      cpId: preparedInit.cpId,
      service: svc,
    });
    return svc;
  }

  /** Construct + register the in-memory CLIChargePointService without
   *  touching the DB. Used by both create() (after DB insert) and
   *  restoreFromDatabase() (DB row already exists).
   *
   *  #447: the charging sessions a previous instance under this id left open
   *  are reconciled here, before anyone hears of the service — a `cp.update`
   *  rebuild drops the in-memory transactions, so they end up interrupted.
   *  The restore path opts out and reconciles once the connector runtime is
   *  back, so a restored transaction keeps its session. */
  private instantiate(
    init: ChargePointInitOptions,
    {
      reconcileSessions = true,
      engineState,
      configurationOverrides,
    }: {
      reconcileSessions?: boolean;
      engineState?: ReturnType<CLIChargePointService["engineStateSnapshot"]>;
      configurationOverrides?: { key: string; value: string }[];
    } = {},
  ): CLIChargePointService {
    const svc = new CLIChargePointService(
      this.withDerivedSoapCallback(init),
      this.database,
      this.scenarioRuns,
      this.chargingSessions,
      this.scenarioDefinitions,
    );
    const unsub = svc.onEvent((evt) => this.bus.publish(init.cpId, evt));
    const unsubSettled = svc.onSessionSettled((info) =>
      this.notifySessionSettled(init.cpId, info),
    );
    // #724: the credentials the CSMS changed with ChangeConfiguration are the
    // row's too, so a restart does not bring the creation-time ones back.
    const unsubCredentials = svc.onSecurityCredentialsChange((change) =>
      persistSecurityCredentials(this.database, init.cpId, change),
    );
    // A firmware update with `bumpVersion` installed a new version: the
    // row's boot data follows, so a restart boots with it.
    const unsubFirmware = svc.onFirmwareVersionChange((bootNotification) =>
      persistBootNotification(this.database, init.cpId, bootNotification),
    );
    this.services.set(init.cpId, svc);
    this.unsubscribes.set(init.cpId, () => {
      unsub();
      unsubSettled();
      unsubCredentials();
      unsubFirmware();
    });
    // #569: before the identity wiring, which puts carried-over overrides
    // back (the opt-in among them) once every key exists.
    wireCsmsUrlChange(() => this.csmsUrlChangeContext(), svc, init.cpId);
    wireIdentityRename(
      () => this.identityRenameContext(),
      svc,
      init.cpId,
      configurationOverrides,
    );
    if (engineState) svc.restoreEngineState(engineState);
    try {
      svc.loadBehaviors(
        this.library.select(init.behaviors),
        init.behaviorParams,
      );
    } catch (error) {
      // A station that cannot load its behaviors is not registered: no ghost
      // under the id, nothing for a later `list` or restart to trip over.
      this.unsubscribes.get(init.cpId)?.();
      this.unsubscribes.delete(init.cpId);
      this.services.delete(init.cpId);
      svc.cleanup();
      throw error;
    }
    if (reconcileSessions) svc.reconcileChargingSessions();
    // The single choke point for "a service now exists under this init" —
    // create(), update() and restoreFromDatabase() all land here.
    this.notifyInitChange();
    return svc;
  }

  private withDerivedSoapCallback(
    init: ChargePointInitOptions,
  ): ChargePointInitOptions {
    return withDerivedSoapCallback(this.options, init);
  }

  private prepareInit(init: ChargePointInitOptions): ChargePointInitOptions {
    return prepareInit({ library: this.library, options: this.options }, init);
  }

  /**
   * `behaviorsColumn`, when given, is written as the `behaviors` value instead
   * of the init's own, `paramsColumn` likewise for `behavior_params` (see
   * {@link storedSelection}).
   */
  private persistCreate(
    init: ChargePointInitOptions,
    behaviorsColumn?: string | null,
    paramsColumn?: string | null,
  ): void {
    persistCreate(this.database, init, behaviorsColumn, paramsColumn);
  }

  private persistRemove(cpId: string): void {
    persistRemove(this.database, cpId);
  }

  remove(cpId: string, opts: { notify?: boolean } = {}): boolean {
    const svc = this.services.get(cpId);
    if (!svc) return false;
    // Detach the CP from the EventBus and the registry map BEFORE cleanup().
    // cleanup() synchronously fires teardown statusChange events; if the CP
    // were still subscribed/registered, the registry bridge would emit a
    // `cp.updated` AFTER `cp.removed`, resurrecting the deleted CP in the UI.
    this.unsubscribes.get(cpId)?.();
    this.unsubscribes.delete(cpId);
    this.services.delete(cpId);
    this.storedSelection.delete(cpId);
    this.storedParams.delete(cpId);
    if (opts.notify !== false) {
      this.notifyRegistryMembership({ change: "removed", cpId, service: svc });
    }
    // Permanent deletion: use dispose() to cancel controller timers.
    svc.cleanup(true);
    // Drop from network sim config store.
    if (this.networkSimManager) {
      this.networkSimManager.onCpDeleted(cpId);
    }
    if (this.database) new SqliteModemRepository(cpId, this.database).delete();
    // Operator-initiated removal: drop the persisted row too. Process
    // shutdown goes through shutdownAll() instead and intentionally
    // leaves rows so restart restores them.
    this.persistRemove(cpId);
    // The in-memory histories have no table for persistRemove to cascade to.
    this.scenarioRuns.deleteForChargePoint(cpId);
    this.chargingSessions.deleteForChargePoint(cpId);
    if (this.scenarioDefinitions instanceof InMemoryScenarioRepository) {
      this.scenarioDefinitions.deleteForChargePoint(cpId);
    }
    this.notifyInitChange();
    return true;
  }

  shutdownAll(): void {
    // Detach every CP from the EventBus + registry BEFORE cleanup(), so the
    // teardown statusChange events can't produce post-removal `cp.updated`
    // pushes (same hazard as remove()).
    const entries = [...this.services];
    for (const [cpId] of entries) {
      this.unsubscribes.get(cpId)?.();
    }
    this.unsubscribes.clear();
    this.services.clear();
    for (const [, svc] of entries) {
      svc.cleanup();
    }
    this.notifyInitChange();
  }

  private notifyInitChange(): void {
    notifyInitChange(this.initChangeSinks);
  }

  private notifyRegistryMembership(event: RegistryMembershipEvent): void {
    notifyRegistryMembership(this.registrySinks, event);
  }
}
