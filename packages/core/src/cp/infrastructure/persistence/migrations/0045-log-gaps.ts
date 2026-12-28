import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * The `log_gaps` table (#1741), shared by `SCHEMA_SQL` and the v45 migration so
 * the two cannot drift: what is missing before the oldest `logs` row of a
 * charge point. No row: nothing is.
 */
export const LOG_GAPS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS log_gaps (
  cp_id   TEXT PRIMARY KEY,
  -- Rows the retention has deleted since the last clear; NULL: not known.
  deleted INTEGER,
  -- 1 once \`logs.clear\` has deleted rows.
  cleared INTEGER NOT NULL DEFAULT 0
);`;

/**
 * v44 → v45: the `log_gaps` table. What an earlier version deleted was not
 * counted. The retention never leaves fewer than 100 rows (the smallest value
 * `--log-db-max-rows-per-cp` takes), so a charge point with fewer has lost
 * none; for the others it is not known.
 */
export const migration0045LogGaps: Migration = {
  version: 45,
  name: "log-gaps",
  up(db: Database): void {
    // SCHEMA_SQL has created the table already when this runs in `runMigrations`.
    db.exec(LOG_GAPS_TABLE_SQL);
    db.run(
      "INSERT OR IGNORE INTO log_gaps (cp_id, deleted) " +
        "SELECT cp_id, NULL FROM logs GROUP BY cp_id HAVING COUNT(*) >= 100",
    );
  },
};
