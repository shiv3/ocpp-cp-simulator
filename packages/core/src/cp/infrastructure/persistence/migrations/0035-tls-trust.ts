import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * v34 → v35 (#1144): `charge_points.tls_trust`, the charge point's choice of
 * TLS trust anchors from the shared registry, as JSON
 * (`{ "mode": "custom-only", "rootFingerprints": [...] }`). NULL, and a row
 * older than the column, is "no choice": the runtime's own roots, as before.
 * Additive.
 */
export const migration0035TlsTrust: Migration = {
  version: 35,
  name: "tls-trust",
  up(db: Database): void {
    const have = new Set(
      db
        .all<{ name: string }>("PRAGMA table_info(charge_points)")
        .map((c) => c.name),
    );
    if (!have.has("tls_trust")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN tls_trust TEXT");
    }
  },
};
