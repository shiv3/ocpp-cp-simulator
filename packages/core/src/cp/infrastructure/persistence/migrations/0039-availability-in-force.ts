import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/** Guarded: v38 adds the column too, before it marks the stations. */
export function addAvailabilityInForce(db: Database): void {
  const cols = db.all<{ name: string }>(
    "PRAGMA table_info(connector_settings)",
  );
  if (cols.some((c) => c.name === "availability_in_force")) return;
  db.exec(
    "ALTER TABLE connector_settings ADD COLUMN availability_in_force INTEGER",
  );
}

/**
 * v39: `connector_settings.availability_in_force` for a database that is at v38
 * already (a build between two releases). Its connectors hold their own state,
 * so no station is marked. See v38.
 */
export const migration0039AvailabilityInForce: Migration = {
  version: 39,
  name: "availability-in-force",
  up: addAvailabilityInForce,
};
