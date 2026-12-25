import type { Logger } from "../../shared/Logger";
import { LogType } from "../../shared/Logger";
import {
  applyDifferentialUpdate,
  applyFullUpdate,
  localListEntry,
  localListSize,
  localListVersion,
  normalizeLocalList,
  type LocalAuthListLimits,
  type LocalAuthListState,
  type LocalAuthorizationEntry,
  type LocalAuthorizationStatus,
  type LocalListUpdate,
  type SendLocalListItem,
  type SendLocalListStatus,
} from "../../../station-kernel/localAuthList";
import { noDatabaseStationStore } from "../persistence/noDatabaseRepositories";
import type { StationStore } from "../persistence/StationStore";
import { StationState } from "../services/StationState";

// The shapes live in the station kernel (`localAuthList.ts`); re-exported for
// the existing import sites.
export type {
  LocalAuthListLimits,
  LocalAuthorizationEntry,
  LocalAuthorizationStatus,
  SendLocalListItem,
  SendLocalListStatus,
};

/** 2.x `LocalAuthListCtrlr.BytesPerMessage`: the store key, and the most
 *  bytes a SendLocalListRequest payload may have (D01.FR.11). */
export const LOCAL_AUTH_LIST_BYTES_PER_MESSAGE_KEY =
  "BytesPerMessageSendLocalList";
export const SEND_LOCAL_LIST_MAX_BYTES = 65536;

/**
 * OCPP 1.6 §9 / §6.18 / §6.10:
 *
 * The window onto the Charge Point's local authorization list (idTag →
 * idTagInfo) and its monotonically increasing `version`, both a slice of the
 * station's state document (`localAuthList`, `station-kernel/localAuthList.ts`)
 * that this class does not copy: it reads the slice, changes it through
 * {@link StationState.apply} with the kernel's pure functions, and writes what
 * changed to its {@link LocalAuthListRepository}. CSMS keeps the list in sync
 * via `SendLocalList.req` (Full replacement or Differential update) and
 * inspects `GetLocalListVersion.req` to decide whether a re-sync is needed.
 *
 * The list is persisted (D3 of docs/analyses/station-core.md) and read back
 * when the station is built, in every host that has a database, with its
 * version. It used to live only while the process did.
 *
 * Note on the `version` field: §6.10 / §9.4 specify -1 as the value a 1.6 CP
 * reports when LocalAuthListManagement is disabled (2.x answers 0, D02.FR.03).
 * The manager itself does not know whether the feature is enabled — the
 * handler consults Configuration (`LocalAuthListEnabled`) and short-circuits to
 * -1 before calling `getVersion()`.
 */
export class LocalAuthListManager {
  private readonly changeListeners = new Set<(entries: number) => void>();
  private readonly logger: Logger;

  constructor(
    logger: Logger,
    private readonly state: StationState = new StationState(),
    private readonly store: StationStore = noDatabaseStationStore(),
  ) {
    this.logger = logger;
  }

  /** Called after every accepted update with the new entry count (#704). */
  onChange(listener: (entries: number) => void): void {
    this.changeListeners.add(listener);
  }

  private notifyChanged(): void {
    const entries = this.size();
    for (const l of this.changeListeners) l(entries);
  }

  getVersion(): number {
    return localListVersion(this.state.get("localAuthList"));
  }

  size(): number {
    return localListSize(this.state.get("localAuthList"));
  }

  getEntry(idTag: string): LocalAuthorizationEntry | undefined {
    return localListEntry(this.state.get("localAuthList"), idTag);
  }

  /**
   * §9.2 Full update: the new list completely replaces the existing one.
   * The supplied `listVersion` may move either way (Full), but not to one
   * `getVersion()` could not report truthfully (`applyFullUpdate`).
   */
  applyFull(
    listVersion: number,
    items: SendLocalListItem[] | undefined,
    limits: LocalAuthListLimits,
  ): SendLocalListStatus {
    return this.applyUpdate(
      () => applyFullUpdate(listVersion, items, limits),
      "replaced",
    );
  }

  /**
   * §9.3 Differential update: each entry is inserted/updated or, when
   * `idTagInfo` is omitted, removed. `listVersion` MUST be strictly
   * greater than the current version, otherwise the CP returns
   * `VersionMismatch` and the list is left untouched.
   */
  applyDifferential(
    listVersion: number,
    items: SendLocalListItem[] | undefined,
    limits: LocalAuthListLimits,
  ): SendLocalListStatus {
    return this.applyUpdate(
      (current) => applyDifferentialUpdate(current, listVersion, items, limits),
      "diff applied",
    );
  }

  /** Drop the list from memory with the station. The stored copy stays: the
   *  next station of this id reads it back. */
  dispose(): void {
    this.state.put("localAuthList", undefined);
    this.changeListeners.clear();
  }

  private applyUpdate(
    update: (current: LocalAuthListState | undefined) => LocalListUpdate,
    done: string,
  ): SendLocalListStatus {
    const outcome = this.state.apply("localAuthList", (current) => {
      const result = update(current);
      return {
        next:
          result.status === "Accepted"
            ? normalizeLocalList(result.next)
            : current,
        result,
      };
    });
    if (outcome.status !== "Accepted") {
      this.logger.warn(outcome.reason, LogType.OCPP);
      return outcome.status;
    }
    this.persist();
    this.logger.info(
      `Local auth list ${done} (version=${outcome.next.version}, entries=${this.size()})`,
      LogType.OCPP,
    );
    this.notifyChanged();
    return "Accepted";
  }

  /** Put the stored list back (what `StationStore.load` read). */
  restore(stored: LocalAuthListState | null): void {
    if (stored) this.state.put("localAuthList", normalizeLocalList(stored));
  }

  private persist(): void {
    try {
      this.store.changed({
        slice: "localAuthList",
        state: this.state.get("localAuthList"),
      });
    } catch (err) {
      console.error("Failed to persist the local authorization list:", err);
    }
  }
}
