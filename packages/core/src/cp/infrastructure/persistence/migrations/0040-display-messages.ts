import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * The `display_messages` table, shared by `SCHEMA_SQL` and the v40
 * migration so the two cannot drift. One row per OCPP 2.x display message a
 * charge point stores (O01.FR.10): the `MessageInfoType` as set, as JSON.
 */
export const DISPLAY_MESSAGES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS display_messages (
  cp_id       TEXT NOT NULL,
  message_id  INTEGER NOT NULL,
  message     TEXT NOT NULL,
  PRIMARY KEY (cp_id, message_id)
);`;

/**
 * v39 → v40: the `display_messages` table. Additive: a database of an
 * earlier version loads with no message stored.
 */
export const migration0040DisplayMessages: Migration = {
  version: 40,
  name: "display-messages",
  up(db: Database): void {
    const present = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'display_messages'",
    );
    if (!present) db.exec(DISPLAY_MESSAGES_TABLE_SQL);
  },
};
