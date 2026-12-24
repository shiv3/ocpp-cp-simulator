import type { Database } from "../../domain/persistence/Database";
import { tablesResetOnStateReset } from "./schema";
import { withTransaction } from "./transaction";

/**
 * Truncate every simulator-owned table in the given database. The schema
 * itself is left in place; `schema_meta` is also preserved so the next
 * boot doesn't re-run migrations against an empty slate.
 *
 * Used by the Settings "Reset all simulator data" button (browser) and the
 * `POST /v1/state/reset` endpoint (daemon). Caller is expected to drop
 * any in-memory caches (ChargePoint instances, repositories' subscriber
 * notifications) afterwards — easiest path is a UI reload.
 */
export function resetSimulatorState(db: Database): void {
  // The list is the schema's own (#326): a table added to SCHEMA_SQL without a
  // TABLES row fails tables.bun.test.ts, so this path cannot silently fall
  // behind again the way it did for `blueprints`.
  const tables = tablesResetOnStateReset();
  // One transaction, and a failure reaches the caller: every table exists
  // after `runMigrations`, so a failing DELETE is a real error (busy, disk
  // full), and a reset must not report success with part of the state left.
  withTransaction(db, () => {
    for (const table of tables) db.run(`DELETE FROM ${table}`);
  });
}
