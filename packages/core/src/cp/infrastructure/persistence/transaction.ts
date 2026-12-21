import type { Database } from "../../domain/persistence/Database";

let savepoints = 0;

/**
 * Run `fn` atomically (#1049): all of its statements commit together or, when
 * it throws, none do (the error is rethrown).
 *
 * Built on a SAVEPOINT, which works the same on every adapter (`bun:sqlite`,
 * `node:sqlite`, sql.js) because it is plain SQL, and nests: outside a
 * transaction it opens one and its RELEASE commits it; inside one (a caller's
 * `BEGIN`, or another `withTransaction`) it only scopes the rollback, and the
 * outer transaction commits.
 */
export function withTransaction<T>(db: Database, fn: () => T): T {
  const name = `sp_${++savepoints}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    } catch {
      // The failure above is the one to report.
    }
    throw err;
  }
}
