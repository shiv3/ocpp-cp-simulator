import type { Migration } from "./index";
import { addAvailabilityInForce } from "./0039-availability-in-force";

/**
 * v38 (#628): `connector_settings.evse_availability`, the Operative /
 * Inoperative flag of the EVSE a connector belongs to, for an EVSE with several
 * connectors. NULL (every row of an older database) means Operative.
 *
 * Until v38 `availability` of a connector was what was in force there, so a
 * station that was Inoperative as a whole has every connector Inoperative too.
 * Since v38 it is the connector's own state, which on OCPP 2.x a station-wide
 * Operative does not touch. `availability_in_force` marks the station row
 * (connector 0) of such a station; the station itself, which knows its OCPP
 * version, gives its connectors their own state back when it starts. A charge
 * point stored as 1.x is not marked: there connector 0 sets every connector.
 */
export const migration0038EvseAvailability: Migration = {
  version: 38,
  name: "evse-availability",
  up(db) {
    const cols = db.all<{ name: string }>(
      "PRAGMA table_info(connector_settings)",
    );
    if (!cols.some((c) => c.name === "evse_availability")) {
      db.exec(
        "ALTER TABLE connector_settings ADD COLUMN evse_availability TEXT",
      );
    }
    addAvailabilityInForce(db);
    db.run(
      "UPDATE connector_settings SET availability_in_force = 1 " +
        "WHERE connector_id = 0 AND availability = 'Inoperative' " +
        "AND NOT EXISTS (SELECT 1 FROM charge_points c " +
        "WHERE c.cp_id = connector_settings.cp_id " +
        "AND COALESCE(c.ocpp_version, 'OCPP-1.6J') NOT LIKE 'OCPP-2%')",
    );
  },
};
