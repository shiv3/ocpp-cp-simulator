import { get, set, createStore, type UseStore } from "idb-keyval";

import { StorageReadError } from "./persistenceErrors";

/**
 * Tiny wrapper around `idb-keyval` for storing the sql.js database dump as
 * a single `Uint8Array` blob under a fixed key. We isolate this in a
 * dedicated module so SqlJsDatabase doesn't import idb-keyval directly —
 * makes it easy to swap the persistence backing (or stub it out for
 * tests / Tauri-on-rust) without touching the SQL layer.
 *
 * DB name + store name are constants on purpose: there's exactly one
 * simulator state DB per browser profile, so versioning happens inside the
 * SQLite schema rather than via multiple IDB stores.
 */
const IDB_DB_NAME = "ocpp-cp-simulator";
const IDB_STORE_NAME = "sqlite-blob";
const BLOB_KEY = "main";

let store: UseStore | null = null;

function getStore(): UseStore {
  if (!store) store = createStore(IDB_DB_NAME, IDB_STORE_NAME);
  return store;
}

/**
 * The stored database, or `null` when nothing is stored yet. A failed read
 * (blocked upgrade, `UnknownError`/`AbortError` under storage pressure, …)
 * throws {@link StorageReadError} instead of answering `null`: "absent" lets
 * the caller start a fresh database and persist it, which on a read failure
 * would overwrite the stored data.
 */
export async function loadBlob(): Promise<Uint8Array | null> {
  let value: Uint8Array | undefined;
  try {
    value = await get<Uint8Array | undefined>(BLOB_KEY, getStore());
  } catch (err) {
    throw new StorageReadError(err);
  }
  return value ?? null;
}

export async function saveBlob(payload: Uint8Array): Promise<void> {
  await set(BLOB_KEY, payload, getStore());
}
