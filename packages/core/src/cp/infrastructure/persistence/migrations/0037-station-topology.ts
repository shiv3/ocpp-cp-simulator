import type { Migration } from "./index";

/**
 * v37 (#628): `charge_points.topology`, the JSON grouping of the connectors
 * into EVSEs. NULL (every row of an older database) means one connector per
 * EVSE, which is what ran before.
 */
export const migration0037StationTopology: Migration = {
  version: 37,
  name: "station-topology",
  up(db) {
    const cols = db.all<{ name: string }>("PRAGMA table_info(charge_points)");
    if (cols.some((c) => c.name === "topology")) return;
    db.exec("ALTER TABLE charge_points ADD COLUMN topology TEXT");
  },
};
