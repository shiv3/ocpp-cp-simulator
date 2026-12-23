/**
 * Errors of the browser persistence layer, in a module with no dependencies so
 * the data provider can recognise them without loading sql.js or idb-keyval.
 */

/**
 * The stored database could not be read (as opposed to "nothing is stored
 * yet"). The caller must not create and persist a fresh database in its
 * place: that would overwrite the user's data with an empty schema.
 */
export class StorageReadError extends Error {
  constructor(cause: unknown) {
    super("Could not read the stored database from IndexedDB", { cause });
    this.name = "StorageReadError";
  }
}

export function isStorageReadError(err: unknown): err is StorageReadError {
  return (
    err instanceof StorageReadError ||
    (err instanceof Error && err.name === "StorageReadError")
  );
}
