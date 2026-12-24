import { noDatabaseStationStore } from "../persistence/noDatabaseRepositories";
import type { StationStore } from "../persistence/StationStore";
import { StationState } from "../services/StationState";
import {
  initialModem,
  insertSim,
  readModemState,
  removeSim,
  replaceSim,
  selectInterface,
  selectReporting,
  setSubscription,
  type ModemChanged,
  type ModemConfig,
  type ModemErrorCode,
  type ModemRefusal,
  type ModemState,
  type NetworkInterface,
  type SimCard,
  type SimCardInit,
  type SimReportingPolicy,
  type SubscriptionState,
} from "../../../station-kernel/modem";

export {
  DEFAULT_SIM_REPORTING,
  modemConfigProblem,
  NETWORK_INTERFACES,
  OPERATOR_MAX_LENGTH,
  SIM_IDENTIFIER_MAX_LENGTH,
  SIM_REPORTING_POLICIES,
  simCardInitProblem,
} from "../../../station-kernel/modem";
export type {
  ModemConfig,
  ModemErrorCode,
  NetworkInterface,
  SimCard,
  SimCardInit,
  SimReportingPolicy,
  SubscriptionState,
} from "../../../station-kernel/modem";

/**
 * Stateful cellular modem and inserted SIM card (#928).
 *
 * Owned by a charge point, independent of the OCPP transport and of the
 * network fault-injection rules: the model says what is physically there
 * (modem, card, subscription state) and never says whether the link works —
 * that is resolved separately (#930).
 *
 * One modem with one SIM slot; no multi-SIM and no eSIM profile switching.
 */

/**
 * The distinct situations (#928). A station without a modem model at all
 * (the legacy default) has no {@link CellularModem}; it is not one of them.
 */
export type ModemSlotState = "no_modem" | "empty" | "inserted";

export interface ModemSnapshot {
  readonly slot: ModemSlotState;
  readonly reporting: SimReportingPolicy;
  readonly networkInterface: NetworkInterface;
  readonly sim: SimCard | null;
}

/** A refused modem command; the state is left as it was. */
export class ModemError extends Error {
  constructor(
    readonly code: ModemErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ModemError";
  }
}

export type ModemChange =
  | { kind: "sim_inserted"; sim: SimCard }
  | { kind: "sim_removed"; sim: SimCard }
  | { kind: "sim_replaced"; previous: SimCard; sim: SimCard }
  | { kind: "subscription_suspended"; sim: SimCard }
  | { kind: "subscription_activated"; sim: SimCard }
  | { kind: "network_interface_changed"; networkInterface: NetworkInterface }
  | { kind: "reporting_policy_changed"; reporting: SimReportingPolicy };

/**
 * ICCID / IMSI are subscriber identifiers; deployments may regulate them. Every
 * read surface (status, RPC, MCP, logs) shows this form: only the last four
 * characters survive. The full value leaves the simulator in one place, the
 * BootNotification that the reporting policy allows (#929).
 */
export function maskSimIdentifier(value: string | undefined): string | null {
  if (value === undefined || value === "") return null;
  if (value.length <= 4) return "*".repeat(value.length);
  return "*".repeat(value.length - 4) + value.slice(-4);
}

/** A card as read surfaces show it: identifiers masked, nothing else hidden. */
export interface RedactedSimCard {
  readonly simId: string;
  readonly iccid: string | null;
  readonly imsi: string | null;
  readonly operator: string | null;
  readonly subscription: SubscriptionState;
}

export function redactSimCard(sim: SimCard): RedactedSimCard {
  return {
    simId: sim.simId,
    iccid: maskSimIdentifier(sim.iccid),
    imsi: maskSimIdentifier(sim.imsi),
    operator: sim.operator ?? null,
    subscription: sim.subscription,
  };
}

export interface RedactedModemState {
  readonly slot: ModemSlotState;
  readonly reporting: SimReportingPolicy;
  readonly networkInterface: NetworkInterface;
  readonly sim: RedactedSimCard | null;
}

/**
 * The window of the cellular modem onto the `modem` slice of the station
 * document: it keeps no state of its own. With a database every change is
 * also written through the {@link ModemRepository} (the same `v: 1` document
 * as before), and a later construction for the same charge point reads it
 * back, so a restart keeps the card, its subscription state and the selected
 * interface. Without a database (`:memory:` daemon, tests) a restart starts
 * from the configured initial state.
 */
export class CellularModem {
  private readonly _listeners = new Set<(change: ModemChange) => void>();

  /**
   * @param config initial state; used only when nothing is persisted for
   *   `cpId`. Persisted state wins: a station whose card was swapped at run
   *   time must not get the configured card back on restart.
   */
  constructor(
    private readonly _cpId: string,
    config: ModemConfig,
    private readonly _store: StationStore = noDatabaseStationStore(),
    private readonly _station: StationState = new StationState(),
    /** The document as stored (what `StationStore.load` read), or null. */
    storedDocument: string | null = null,
  ) {
    const stored = decodeStored(storedDocument);
    if (stored) {
      this._station.put("modem", stored);
      return;
    }
    const initial = initialModem(_cpId, config);
    if ("error" in initial) throw refusal(initial);
    this._station.put("modem", initial);
    this.persist();
  }

  private get state(): ModemState {
    // Built in the constructor and never removed.
    return this._station.get("modem") as ModemState;
  }

  get slot(): ModemSlotState {
    if (!this.state.present) return "no_modem";
    return this.state.sim ? "inserted" : "empty";
  }

  get networkInterface(): NetworkInterface {
    return this.state.networkInterface;
  }

  get reporting(): SimReportingPolicy {
    return this.state.reporting;
  }

  /** The card in the slot, or `null`. */
  get sim(): SimCard | null {
    return this.state.sim;
  }

  snapshot(): ModemSnapshot {
    return {
      slot: this.slot,
      reporting: this.state.reporting,
      networkInterface: this.state.networkInterface,
      sim: this.state.sim,
    };
  }

  /** Identifiers masked: what status, RPC and MCP return. */
  redacted(): RedactedModemState {
    const { sim } = this.state;
    return {
      slot: this.slot,
      reporting: this.state.reporting,
      networkInterface: this.state.networkInterface,
      sim: sim ? redactSimCard(sim) : null,
    };
  }

  onChange(listener: (change: ModemChange) => void): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  insertSim(init: SimCardInit): SimCard {
    const done = this.accept(insertSim(this.state, this._cpId, init));
    this.commit({ kind: "sim_inserted", sim: done.sim });
    return done.sim;
  }

  removeSim(): SimCard {
    const done = this.accept(removeSim(this.state));
    this.commit({ kind: "sim_removed", sim: done.sim });
    return done.sim;
  }

  /** Swap the card for a new one (new `simId`); the slot must be occupied. */
  replaceSim(init: SimCardInit): SimCard {
    const done = this.accept(replaceSim(this.state, this._cpId, init));
    this.commit({
      kind: "sim_replaced",
      previous: done.previous as SimCard,
      sim: done.sim,
    });
    return done.sim;
  }

  /** The card stays in the slot with the same identifiers. */
  suspendSubscription(): SimCard {
    const done = this.accept(setSubscription(this.state, "suspended"));
    this.commit({ kind: "subscription_suspended", sim: done.sim });
    return done.sim;
  }

  activateSubscription(): SimCard {
    const done = this.accept(setSubscription(this.state, "active"));
    this.commit({ kind: "subscription_activated", sim: done.sim });
    return done.sim;
  }

  setNetworkInterface(networkInterface: NetworkInterface): void {
    const next = selectInterface(this.state, networkInterface);
    if ("error" in next) throw refusal(next);
    if (next === this.state) return;
    this._station.put("modem", next);
    this.commit({ kind: "network_interface_changed", networkInterface });
  }

  /** What the BootNotification reports of the card; see {@link projectBootIdentifiers}. */
  setReportingPolicy(reporting: SimReportingPolicy): void {
    const next = selectReporting(this.state, reporting);
    if ("error" in next) throw refusal(next);
    if (next === this.state) return;
    this._station.put("modem", next);
    this.commit({ kind: "reporting_policy_changed", reporting });
  }

  /** Keep an accepted change, throw a refused one. */
  private accept(result: ModemChanged | ModemRefusal): ModemChanged {
    if ("error" in result) throw refusal(result);
    this._station.put("modem", result.next);
    return result;
  }

  private commit(change: ModemChange): void {
    this.persist();
    for (const listener of [...this._listeners]) listener(change);
  }

  private persist(): void {
    try {
      this._store.changed({
        slice: "modem",
        document: JSON.stringify({ v: 1, ...this.state }),
      });
    } catch {
      // Persistence is best-effort: the in-memory state stays authoritative.
    }
  }

  /**
   * A modem rebuilt from the persisted document, or `null` when none (or an
   * unreadable one) is stored: a restart without the initial `modem` config
   * still brings a persisted modem back.
   */
  static restore(
    cpId: string,
    storedDocument: string | null,
    store?: StationStore,
    station?: StationState,
  ): CellularModem | null {
    if (decodeStored(storedDocument) === null) return null;
    return new CellularModem(cpId, {}, store, station, storedDocument);
  }
}

/** The state a stored document holds, or null when there is none or it does
 *  not decode (a corrupt row is treated as absent, like the other stores). */
function decodeStored(document: string | null): ModemState | null {
  if (document === null) return null;
  try {
    const parsed = JSON.parse(document) as { v?: unknown };
    return parsed.v === 1 ? readModemState(parsed) : null;
  } catch {
    return null;
  }
}

function refusal(r: ModemRefusal): ModemError {
  return new ModemError(r.error, r.message);
}
