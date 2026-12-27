import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * v42 → v43: `charge_points.ocpp_identity`, the identity a station uses
 * towards its CSMS when it is not the `cp_id` (the process-wide key). NULL,
 * and a row older than the column, is "the identity is the cp_id": exactly
 * what every stored row meant before. Additive.
 */
export const migration0043OcppIdentity: Migration = {
  version: 43,
  name: "ocpp-identity",
  up(db: Database): void {
    const have = new Set(
      db
        .all<{ name: string }>("PRAGMA table_info(charge_points)")
        .map((c) => c.name),
    );
    if (!have.has("ocpp_identity")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN ocpp_identity TEXT");
    }
  },
};
