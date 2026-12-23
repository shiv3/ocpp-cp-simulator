import type { Database } from "../../domain/persistence/Database";
import type { ParsedTlsRoot } from "../../domain/security/tlsTrustRoot";

interface TlsRootRow {
  fingerprint: string;
  pem: string;
  subject: string;
  issuer: string;
  not_before: string;
  not_after: string;
  self_signed: number;
  created_at: string;
}

export interface StoredTlsRoot extends ParsedTlsRoot {
  readonly createdAt: string;
}

/**
 * The daemon's shared registry of public CA certificates (#1143), keyed by the
 * SHA-256 fingerprint of the DER certificate.
 *
 * Like {@link BlueprintRepository}, it keeps roots in memory without
 * `--state-db` rather than dropping them: a throwaway daemon that imports a
 * root and uses it in the same run is the common CI case. Validation is the
 * caller's (`parseTlsRootPem`); this only stores and returns.
 */
export class TlsRootRepository {
  private readonly inMemory = new Map<string, StoredTlsRoot>();

  constructor(private readonly database: Database | null) {}

  list(): StoredTlsRoot[] {
    if (!this.database) {
      return [...this.inMemory.values()].sort((a, b) =>
        a.fingerprint < b.fingerprint ? -1 : 1,
      );
    }
    return this.database
      .all<TlsRootRow>("SELECT * FROM tls_roots ORDER BY fingerprint ASC")
      .map(fromRow);
  }

  get(fingerprint: string): StoredTlsRoot | null {
    if (!this.database) return this.inMemory.get(fingerprint) ?? null;
    const row = this.database.get<TlsRootRow>(
      "SELECT * FROM tls_roots WHERE fingerprint = ?",
      [fingerprint],
    );
    return row ? fromRow(row) : null;
  }

  count(): number {
    if (!this.database) return this.inMemory.size;
    return (
      this.database.get<{ n: number }>("SELECT COUNT(*) AS n FROM tls_roots")
        ?.n ?? 0
    );
  }

  /** Stores `root`; false when its fingerprint is already stored. */
  add(root: ParsedTlsRoot, createdAt: string): boolean {
    if (this.get(root.fingerprint)) return false;
    if (!this.database) {
      this.inMemory.set(root.fingerprint, { ...root, createdAt });
      return true;
    }
    this.database.run(
      "INSERT INTO tls_roots (fingerprint, pem, subject, issuer, not_before, " +
        "not_after, self_signed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        root.fingerprint,
        root.pem,
        root.subject,
        root.issuer,
        root.notBefore,
        root.notAfter,
        root.selfSigned ? 1 : 0,
        createdAt,
      ],
    );
    return true;
  }

  /** True when a root was removed. */
  delete(fingerprint: string): boolean {
    if (!this.get(fingerprint)) return false;
    if (!this.database) {
      this.inMemory.delete(fingerprint);
      return true;
    }
    this.database.run("DELETE FROM tls_roots WHERE fingerprint = ?", [
      fingerprint,
    ]);
    return true;
  }
}

function fromRow(row: TlsRootRow): StoredTlsRoot {
  return {
    fingerprint: row.fingerprint,
    pem: row.pem,
    subject: row.subject,
    issuer: row.issuer,
    notBefore: row.not_before,
    notAfter: row.not_after,
    selfSigned: row.self_signed === 1,
    createdAt: row.created_at,
  };
}
