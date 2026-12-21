import type { Database } from "../../../domain/persistence/Database";
import type { Migration } from "./index";

/**
 * The `tx_ended_samples` table (#1049), shared by `SCHEMA_SQL` and the v33
 * migration so the two cannot drift. One row per entry of a connector's
 * transaction-end meter history (`Transaction.txEndedSamples`), appended in
 * `seq` order while the transaction runs and deleted when it ends.
 */
export const TX_ENDED_SAMPLES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tx_ended_samples (
  cp_id        TEXT NOT NULL,
  connector_id INTEGER NOT NULL,
  seq          INTEGER NOT NULL,
  sample_json  TEXT NOT NULL,
  PRIMARY KEY (cp_id, connector_id, seq)
);`;

/**
 * v32 → v33 (#1049): the `tx_ended_samples` table. Additive. A database that
 * still holds the history inside `connector_runtime.transaction_json` keeps
 * restoring it from there; the next save moves it to the table.
 */
export const migration0033TxEndedSamples: Migration = {
  version: 33,
  name: "tx-ended-samples",
  up(db: Database): void {
    const present = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tx_ended_samples'",
    );
    if (!present) db.exec(TX_ENDED_SAMPLES_TABLE_SQL);
  },
};
