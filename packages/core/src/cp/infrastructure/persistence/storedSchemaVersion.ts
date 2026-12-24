import type { Database } from "../../domain/persistence/Database";

export class SchemaVersionCorruptError extends Error {
  constructor(public readonly stored: string) {
    super(
      `Refusing to open state DB: stored schema version "${stored}" is not ` +
        `a version number. The file is damaged or was not written by the ` +
        `simulator; restore a backup or point --state-db at a fresh path.`,
    );
    this.name = "SchemaVersionCorruptError";
  }
}

/**
 * The version stamped in `schema_meta`, or 0 for a file that has none yet
 * (a fresh DB, or one written before the stamp existed). Read without
 * creating anything. A stamp that is not a whole number used to read as
 * `NaN`, which passed the newer-than check and skipped every migration
 * before the file was re-stamped as current.
 */
export function readStoredVersion(db: Database): number {
  const table = db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'",
  );
  if (!table) return 0;
  const row = db.get<{ value: string }>(
    "SELECT value FROM schema_meta WHERE key = 'version'",
  );
  if (!row) return 0;
  if (!/^\d+$/.test(row.value)) throw new SchemaVersionCorruptError(row.value);
  return Number(row.value);
}

/**
 * Thrown when the on-disk DB was written by a future / forward-incompatible
 * build of the simulator. We refuse to open it rather than silently
 * dropping or rewriting data the older code doesn't understand.
 */
export class SchemaVersionMismatchError extends Error {
  constructor(
    public readonly stored: number,
    public readonly supported: number,
  ) {
    super(
      `Refusing to open state DB: stored schema version ${stored} is ` +
        `newer than the simulator's supported version ${supported}. ` +
        `Upgrade the simulator or point --state-db at a fresh path.`,
    );
    this.name = "SchemaVersionMismatchError";
  }
}
