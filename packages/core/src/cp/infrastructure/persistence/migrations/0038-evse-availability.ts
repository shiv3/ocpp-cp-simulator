import type { Migration } from "./index";

/**
 * v38 (#628): `connector_settings.evse_availability`, the Operative /
 * Inoperative flag of the EVSE a connector belongs to, for an EVSE with several
 * connectors. NULL (every row of an older database) means Operative.
 */
export const migration0038EvseAvailability: Migration = {
  version: 38,
  name: "evse-availability",
  up(db) {
    const cols = db.all<{ name: string }>(
      "PRAGMA table_info(connector_settings)",
    );
    if (cols.some((c) => c.name === "evse_availability")) return;
    db.exec("ALTER TABLE connector_settings ADD COLUMN evse_availability TEXT");
  },
};
