import type { Migration } from "./index";

/**
 * v36: `connector_runtime.facts_json`, what is true at the connector
 * (`StoredConnectorFacts`). The status a connector shows is computed from it.
 * Guarded like the earlier column migrations; NULL (every row of an older
 * database) restores as before, from the stored status, and the next save of
 * the row fills it.
 */
export const migration0036ConnectorFacts: Migration = {
  version: 36,
  name: "connector-facts",
  up(db) {
    const cols = new Set(
      db
        .all<{ name: string }>("PRAGMA table_info(connector_runtime)")
        .map((c) => c.name),
    );
    if (!cols.has("facts_json")) {
      db.exec("ALTER TABLE connector_runtime ADD COLUMN facts_json TEXT");
    }
  },
};
