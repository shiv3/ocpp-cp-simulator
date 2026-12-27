import type { Migration } from "./index";

/**
 * v44: `charge_points.boot_on_reconnect` (TEXT, `"always"` or `"never"`; NULL
 * is the default `"spec"`). Guarded like the earlier column migrations; every
 * row of an older database restores as the default.
 */
export const migration0044BootOnReconnect: Migration = {
  version: 44,
  name: "boot-on-reconnect",
  up(db) {
    const cols = new Set(
      db
        .all<{ name: string }>("PRAGMA table_info(charge_points)")
        .map((c) => c.name),
    );
    if (!cols.has("boot_on_reconnect")) {
      db.exec("ALTER TABLE charge_points ADD COLUMN boot_on_reconnect TEXT");
    }
  },
};
