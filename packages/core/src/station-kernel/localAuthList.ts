/**
 * The local authorization list of a station as state (docs/analyses/
 * station-core.md, slice `localAuthList`): the CSMS-sent identifiers and the
 * version of the list. Plain JSON, and absent from the document while the list
 * is empty at version 0, as it is on a station that was never sent one. Every
 * change is a pure function from the slice to the next one.
 *
 * Nothing here reads a clock, logs or stores anything. The owner that applies
 * the functions is `StationState` in the domain layer; `LocalAuthListManager`
 * is the window the rest of the station uses.
 *
 * Nothing in this directory may import anything outside it.
 */

import { foldIdToken } from "./idToken";

/** 1.6 AuthorizationStatus, plus the 2.x AuthorizationStatusEnumType values. */
export type LocalAuthorizationStatus =
  | "Accepted"
  | "Blocked"
  | "Expired"
  | "Invalid"
  | "ConcurrentTx"
  | "NoCredit"
  | "NotAllowedTypeEVSE"
  | "NotAtThisLocation"
  | "NotAtThisTime"
  | "Unknown";

/**
 * idTagInfo stored in the list (1.6 `SendLocalList` entries; 2.x entries map
 * onto the same shape: `cacheExpiryDateTime` is `expiryDate`,
 * `groupIdToken.idToken` is `parentIdTag`). Optional fields are present only
 * when the CSMS sent them.
 */
export interface LocalAuthorizationEntry {
  readonly status: LocalAuthorizationStatus;
  /** ISO 8601 date-time, as received. */
  readonly expiryDate?: string;
  readonly parentIdTag?: string;
}

export interface LocalAuthListState {
  readonly version: number;
  /** By the folded identifier (`foldIdToken`). */
  readonly entries: Readonly<Record<string, LocalAuthorizationEntry>>;
}

export interface SendLocalListItem {
  readonly idTag: string;
  readonly idTagInfo?: LocalAuthorizationEntry;
}

export type SendLocalListStatus =
  "Accepted" | "Failed" | "NotSupported" | "VersionMismatch";

export interface LocalAuthListLimits {
  /** Most entries the list may hold (`LocalAuthListMaxLength`). */
  readonly localAuthListMaxLength: number;
  /** Most entries one update may carry (`SendLocalListMaxLength`). */
  readonly sendLocalListMaxLength: number;
}

/** What an update did: the list to keep, or why it stays as it was. */
export type LocalListUpdate =
  | { readonly status: "Accepted"; readonly next: LocalAuthListState }
  | {
      readonly status: "Failed" | "VersionMismatch";
      /** For the log line; the list is left untouched. */
      readonly reason: string;
    };

/** The slice for a list that holds nothing, or `undefined` (absent). */
export function normalizeLocalList(
  state: LocalAuthListState,
): LocalAuthListState | undefined {
  return state.version === 0 && Object.keys(state.entries).length === 0
    ? undefined
    : state;
}

export function localListVersion(
  state: LocalAuthListState | undefined,
): number {
  return state?.version ?? 0;
}

export function localListSize(state: LocalAuthListState | undefined): number {
  return state ? Object.keys(state.entries).length : 0;
}

export function localListEntry(
  state: LocalAuthListState | undefined,
  idTag: string,
): LocalAuthorizationEntry | undefined {
  const key = foldIdToken(idTag);
  return state && Object.hasOwn(state.entries, key)
    ? state.entries[key]
    : undefined;
}

/**
 * §9.2 Full update: the new list completely replaces the existing one, and the
 * supplied version is taken as it is (the spec lets it move either way).
 * Entries without `idTagInfo` are not part of the result.
 */
export function applyFullUpdate(
  listVersion: number,
  items: readonly SendLocalListItem[] | undefined,
  limits: LocalAuthListLimits,
): LocalListUpdate {
  const next = items ?? [];
  if (next.length > limits.sendLocalListMaxLength) {
    return {
      status: "Failed",
      reason: `SendLocalList Full rejected: ${next.length} entries > SendLocalListMaxLength ${limits.sendLocalListMaxLength}`,
    };
  }
  if (next.length > limits.localAuthListMaxLength) {
    return {
      status: "Failed",
      reason: `SendLocalList Full rejected: ${next.length} entries > LocalAuthListMaxLength ${limits.localAuthListMaxLength}`,
    };
  }
  const entries: Record<string, LocalAuthorizationEntry> = {};
  for (const item of next) {
    if (item.idTagInfo) {
      define(entries, foldIdToken(item.idTag), toEntry(item.idTagInfo));
    }
  }
  return { status: "Accepted", next: { version: listVersion, entries } };
}

/**
 * §9.3 Differential update: each entry is inserted or updated or, when
 * `idTagInfo` is omitted, removed. The version must be strictly greater than
 * the current one, or the list is left as it is and the answer is
 * `VersionMismatch`.
 */
export function applyDifferentialUpdate(
  state: LocalAuthListState | undefined,
  listVersion: number,
  items: readonly SendLocalListItem[] | undefined,
  limits: LocalAuthListLimits,
): LocalListUpdate {
  const current = localListVersion(state);
  if (listVersion <= current) {
    return {
      status: "VersionMismatch",
      reason: `SendLocalList Differential rejected: version ${listVersion} <= current ${current}`,
    };
  }
  const updates = items ?? [];
  if (updates.length > limits.sendLocalListMaxLength) {
    return {
      status: "Failed",
      reason: `SendLocalList Differential rejected: ${updates.length} entries > SendLocalListMaxLength ${limits.sendLocalListMaxLength}`,
    };
  }
  const entries: Record<string, LocalAuthorizationEntry> = {
    ...state?.entries,
  };
  for (const item of updates) {
    const key = foldIdToken(item.idTag);
    if (item.idTagInfo) define(entries, key, toEntry(item.idTagInfo));
    else delete entries[key];
  }
  const size = Object.keys(entries).length;
  if (size > limits.localAuthListMaxLength) {
    return {
      status: "Failed",
      reason: `SendLocalList Differential rejected: post-merge size ${size} > LocalAuthListMaxLength ${limits.localAuthListMaxLength}`,
    };
  }
  return { status: "Accepted", next: { version: listVersion, entries } };
}

/** An own property even for a key such as `__proto__`, which a plain
 *  assignment would take for the prototype. */
function define(
  entries: Record<string, LocalAuthorizationEntry>,
  key: string,
  value: LocalAuthorizationEntry,
): void {
  Object.defineProperty(entries, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Copy only the fields the list keeps, dropping any extras of the wire. */
function toEntry(info: LocalAuthorizationEntry): LocalAuthorizationEntry {
  return {
    status: info.status,
    ...(info.expiryDate !== undefined ? { expiryDate: info.expiryDate } : {}),
    ...(info.parentIdTag !== undefined
      ? { parentIdTag: info.parentIdTag }
      : {}),
  };
}
