import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * The `local_auth_list` table, shared by `SCHEMA_SQL` and the v35 migration so
 * the two cannot drift: one row per charge point, the version of the list and
 * its entries as one JSON object (the `localAuthList` slice of the station
 * document, so the stored value is the one the document holds).
 */
export const LOCAL_AUTH_LIST_TABLE_SQL = `CREATE TABLE IF NOT EXISTS local_auth_list (
  cp_id    TEXT PRIMARY KEY,
  version  INTEGER NOT NULL,
  entries  TEXT NOT NULL
);`;

/**
 * v34 → v35: the `local_auth_list` table, so the list a CSMS sent survives a
 * restart. Additive; `IF NOT EXISTS` in `SCHEMA_SQL` has usually created it by
 * now, and the `sqlite_master` probe keeps the step correct on its own.
 */
export const migration0035LocalAuthList: Migration = {
  version: 35,
  name: "local-auth-list",
  up(db: Database): void {
    const present = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'local_auth_list'",
    );
    if (!present) db.exec(LOCAL_AUTH_LIST_TABLE_SQL);
  },
};
