import type { Migration } from "./index";

/**
 * v34: `connector_runtime.cable_plugged` (INTEGER, 1 or 0), whether a cable is
 * plugged in at the EV side of the connector. Guarded like the earlier column
 * migrations; NULL (every row of an older database) restores as before, with
 * the cable inferred from the stored status and transaction.
 */
export const migration0034ConnectorCable: Migration = {
  version: 34,
  name: "connector-cable",
  up(db) {
    const cols = new Set(
      db
        .all<{ name: string }>("PRAGMA table_info(connector_runtime)")
        .map((c) => c.name),
    );
    if (!cols.has("cable_plugged")) {
      db.exec("ALTER TABLE connector_runtime ADD COLUMN cable_plugged INTEGER");
    }
  },
};
