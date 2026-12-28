import type { Database } from "../../domain/persistence/Database";
import { withTransaction } from "./transaction";

/** What is missing before the oldest stored log row of a charge point. */
export interface LogGap {
  /** Rows the retention has deleted since the last clear; `null`: not known,
   *  the database is older than the counter. */
  readonly deleted: number | null;
  readonly cleared: boolean;
}

export function readLogGap(db: Database, cpId: string): LogGap {
  const row = db.get<{ deleted: number | null; cleared: number }>(
    "SELECT deleted, cleared FROM log_gaps WHERE cp_id = ?",
    [cpId],
  );
  return row
    ? { deleted: row.deleted, cleared: row.cleared === 1 }
    : { deleted: 0, cleared: false };
}

/** Deletes all but the newest `keep` of the `count` rows of a charge point, and
 *  counts them: both happen, or neither. */
export function trimLogRows(
  db: Database,
  cpId: string,
  count: number,
  keep: number,
): void {
  withTransaction(db, () => {
    db.run(
      "DELETE FROM logs WHERE cp_id = ? AND id NOT IN (" +
        "  SELECT id FROM logs WHERE cp_id = ? ORDER BY id DESC LIMIT ?" +
        ")",
      [cpId, cpId, keep],
    );
    // An unknown number becomes the known part of it: "at least".
    db.run(
      "INSERT INTO log_gaps (cp_id, deleted) VALUES (?, ?) " +
        "ON CONFLICT (cp_id) DO UPDATE SET " +
        "deleted = COALESCE(deleted, 0) + excluded.deleted",
      [cpId, count - keep],
    );
  });
}

/** Deletes the rows of a charge point. The counter starts again, and that
 *  something was cleared stays known when there was something to clear. */
export function clearLogRows(db: Database, cpId: string): void {
  withTransaction(db, () => {
    db.run(
      "INSERT INTO log_gaps (cp_id, deleted, cleared) " +
        "SELECT ?, 0, 1 WHERE EXISTS (SELECT 1 FROM logs WHERE cp_id = ?) " +
        "ON CONFLICT (cp_id) DO UPDATE SET deleted = 0, cleared = 1",
      [cpId, cpId],
    );
    db.run("DELETE FROM logs WHERE cp_id = ?", [cpId]);
  });
}
