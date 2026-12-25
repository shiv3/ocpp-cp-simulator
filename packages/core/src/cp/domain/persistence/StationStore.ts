import type { DisplayMessage } from "../../../station-kernel/displayMessages";
import type { LocalAuthListState } from "../../../station-kernel/localAuthList";
import type { MonitoringBase } from "../monitoring/MonitoringStore";
import type { VariableMonitor } from "../monitoring/VariableMonitor";
import type { AuthorizationCacheEntry } from "../auth/AuthorizationCache";
import type { StoredConfigurationOverride } from "./ConfigurationOverrideRepository";
import type { PersistedEngineState } from "../engine/ChargerState";
import type { OCPPAvailability } from "../types/OcppTypes";
import type { ConnectorRuntimeSnapshot } from "./ConnectorRuntimeRepository";
import type { StoredPendingMessage } from "./PendingMessageRepository";
import type { PersistedMonitor } from "./VariableMonitorRepository";

/**
 * What a station finds stored when it starts, slice by slice (M11, design
 * 4.8). `load` reads these in this order: the local authorization list, the
 * authorization cache, the modem, the configuration overrides. The windows
 * onto the station document restore from them in the order the station builds
 * them (the configuration needs its definitions, so it comes last); nothing
 * else reads a table when a station starts.
 */
export interface StoredStation {
  /** The local list and its version (D3), or null when none is stored. */
  readonly localAuthList: LocalAuthListState | null;
  /** The cache rows, in no particular order. */
  readonly authorizationCache: readonly AuthorizationCacheEntry[];
  /** The modem document as stored (`v: 1`), or null; its window decodes it. */
  readonly modem: string | null;
  /** The configuration overrides (also rows that are not variables, such as
   *  the pending identity), in no particular order. */
  readonly configuration: readonly StoredConfigurationOverride[];
}

/** The monitors a station finds stored when it wires variable monitoring. */
export interface StoredMonitoring {
  readonly monitors: readonly PersistedMonitor[];
  readonly activeBase: MonitoringBase | undefined;
}

/**
 * A slice of the station document changed: the store writes the rows the
 * change touches. A failure throws; the window that told the store decides
 * what to do (log and carry on in memory, as before).
 */
export type StationChange =
  /** The whole list; `undefined`: it holds nothing any more. */
  | {
      readonly slice: "localAuthList";
      readonly state: LocalAuthListState | undefined;
    }
  | {
      readonly slice: "authorizationCache";
      readonly upsert: AuthorizationCacheEntry;
    }
  | { readonly slice: "authorizationCache"; readonly delete: string }
  | { readonly slice: "authorizationCache"; readonly clear: true }
  | { readonly slice: "modem"; readonly document: string }
  /** One override row, already encoded. */
  | {
      readonly slice: "configuration";
      readonly key: string;
      readonly value: string;
    }
  /** The runtime row of one connector, whole (status, facts, availability,
   *  transaction, meter, SoC, scenario position). */
  | {
      readonly slice: "connector";
      readonly connectorId: number;
      readonly runtime: ConnectorRuntimeSnapshot;
    }
  /** The charger engine's state, whole. */
  | { readonly slice: "engine"; readonly state: PersistedEngineState }
  /** The waiting transaction-related messages (the outbox). */
  | { readonly slice: "outbox"; readonly insert: StoredPendingMessage }
  | { readonly slice: "outbox"; readonly delete: string }
  | {
      readonly slice: "outbox";
      readonly attempts: { readonly messageId: string; readonly count: number };
    }
  | { readonly slice: "outbox"; readonly clear: true }
  /** The Operative / Inoperative flag of a connector (`0`: the station). */
  | {
      readonly slice: "connectorSettings";
      readonly connectorId: number;
      /** The connector's own (connector 0: the station's). */
      readonly availability: OCPPAvailability;
      /** Its EVSE's, when the EVSE has other connectors too. */
      readonly evseAvailability?: OCPPAvailability;
    }
  /** One OCPP 2.x display message stored or removed (O01.FR.10). */
  | { readonly slice: "displayMessages"; readonly save: DisplayMessage }
  | { readonly slice: "displayMessages"; readonly delete: number }
  /** The stored messages become exactly these (a snapshot restore). */
  | {
      readonly slice: "displayMessages";
      readonly replaceAll: readonly DisplayMessage[];
    }
  | { readonly slice: "monitoring"; readonly save: VariableMonitor }
  | { readonly slice: "monitoring"; readonly delete: number }
  | { readonly slice: "monitoring"; readonly base: MonitoringBase }
  | {
      readonly slice: "monitoring";
      readonly triggered: { readonly id: number; readonly value: boolean };
    };

/**
 * The one port through which a station's state is read when it starts and
 * written when a slice changes (M11, design 4.8). The first implementation is a
 * facade over the existing tables ({@link RepositoryStationStore}): same rows,
 * same moments of writing.
 */
export interface StationStore {
  /** Everything {@link StoredStation} holds; a slice that cannot be read is
   *  reported (console) and comes back empty. */
  load(): StoredStation;
  /** The display messages of an OCPP 2.x station, by increasing id; a failure
   *  is reported and none comes back. */
  loadDisplayMessages(): DisplayMessage[];
  /** The monitors of an OCPP 2.x station; a failure throws. */
  loadMonitoring(): StoredMonitoring;
  /** One stored configuration row, or null (a failure is reported). */
  override(key: string): string | null;
  /** The stored configuration rows (a failure is reported, rows empty). */
  overrides(): StoredConfigurationOverride[];
  /** The stored runtime of one connector, or null; a failure throws. */
  loadConnector(connectorId: number): ConnectorRuntimeSnapshot | null;
  /** The stored availability flag of a connector, or null; a failure throws. */
  loadAvailability(connectorId: number): OCPPAvailability | null;
  /** OCPP 2.x: turn connector flags an older build stored as in force into the
   *  connectors' own, once; a failure throws. */
  resetAvailabilityInForce(): void;
  /** The stored flag of the connector's EVSE, or null. */
  loadEvseAvailability(connectorId: number): OCPPAvailability | null;
  /** The stored outbox, by ascending `seq`; a failure throws. */
  loadOutbox(): StoredPendingMessage[];
  /** The stored engine state as written (a window parses it), or null. */
  loadEngine(): unknown;
  changed(change: StationChange): void;
}
