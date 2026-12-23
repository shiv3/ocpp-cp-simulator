import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * The `tls_roots` table (#1143), shared by `SCHEMA_SQL` and the v34 migration
 * so the two cannot drift. The daemon's shared registry of public CA
 * certificates, keyed by the SHA-256 fingerprint of the DER certificate.
 * Public material only; a private key is refused before it gets here.
 */
export const TLS_ROOTS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tls_roots (
  fingerprint TEXT PRIMARY KEY,
  pem         TEXT NOT NULL,
  subject     TEXT NOT NULL,
  issuer      TEXT NOT NULL,
  not_before  TEXT NOT NULL,
  not_after   TEXT NOT NULL,
  self_signed INTEGER NOT NULL,
  created_at  TEXT NOT NULL
);`;

/** v33 → v34 (#1143): the `tls_roots` table. Additive. */
export const migration0034TlsRoots: Migration = {
  version: 34,
  name: "tls-roots",
  up(db: Database): void {
    const present = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tls_roots'",
    );
    if (!present) db.exec(TLS_ROOTS_TABLE_SQL);
  },
};
