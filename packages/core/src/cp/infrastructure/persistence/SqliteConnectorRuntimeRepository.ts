import type {
  Transaction,
  TxEndedSample,
} from "../../domain/connector/Transaction";
import type { Database } from "../../domain/persistence/Database";
import { parseStoredFacts } from "../../domain/connector/storedConnectorFacts";
import { parseStoredJson } from "./parseStoredJson";
import { buildUpsert } from "./upsert";
import { checkpointsOf } from "./checkpoints";
import { withTransaction } from "./transaction";
import type {
  OCPPAvailability,
  OCPPStatus,
} from "../../domain/types/OcppTypes";
import type {
  CheckpointSchedule,
  ConnectorRuntimeRepository,
  ConnectorRuntimeSnapshot,
  ScenarioPositionSnapshot,
} from "../../domain/persistence/ConnectorRuntimeRepository";

interface ConnectorRuntimeRow {
  /** For whoever reads the table. A row is restored from `facts_json`; from
   *  the status only when it has none. */
  status: string;
  availability: string;
  scheduled_availability: string | null;
  transaction_json: string | null;
  /** 1 / 0; `null` on rows written before the v34 migration added it. */
  cable_plugged: number | null;
  /** `null` on rows written before the v36 migration added it. */
  facts_json: string | null;
  meter_value_wh: number;
  soc_percent: number | null;
  /** 1 / 0; `null` on rows written before the v12 migration added it. */
  soc_awaits_next_transaction: number | null;
  last_auto_started_scenario_key: string | null;
  scenario_position_json: string | null;
}

/**
 * SQLite-backed {@link ConnectorRuntimeRepository}. One row per
 * `(cp_id, connector_id)`. Transaction is serialised as JSON because the
 * shape (especially the optional reservation/stop-reason/EV fields) is
 * driven by OCPP and changes too often to track as relational columns.
 */
export class SqliteConnectorRuntimeRepository implements ConnectorRuntimeRepository {
  readonly checkpoints: CheckpointSchedule;

  constructor(private readonly database: Database) {
    this.checkpoints = checkpointsOf(database);
  }

  load(cpId: string, connectorId: number): ConnectorRuntimeSnapshot | null {
    const row = this.database.get<ConnectorRuntimeRow>(
      "SELECT status, availability, scheduled_availability, transaction_json, cable_plugged, " +
        "facts_json, meter_value_wh, soc_percent, soc_awaits_next_transaction, " +
        "last_auto_started_scenario_key, scenario_position_json " +
        "FROM connector_runtime WHERE cp_id = ? AND connector_id = ?",
      [cpId, connectorId],
    );
    if (!row) return null;
    const facts =
      row.facts_json === null
        ? null
        : parseStoredFacts(parseStoredJson(row.facts_json, "energyTransfer"));
    return {
      status: row.status as OCPPStatus,
      availability: row.availability as OCPPAvailability,
      scheduledAvailability:
        row.scheduled_availability == null
          ? null
          : (row.scheduled_availability as OCPPAvailability),
      transaction: this.withHistory(
        cpId,
        connectorId,
        deserializeTransaction(row.transaction_json, cpId, connectorId),
      ),
      ...(row.cable_plugged === null
        ? {}
        : { cablePlugged: row.cable_plugged === 1 }),
      ...(facts ? { facts } : {}),
      meterValueWh: row.meter_value_wh,
      socPercent: row.soc_percent,
      // SQLite has no boolean; pre-v12 rows have NULL here and mean `false`.
      socAwaitsNextTransaction: row.soc_awaits_next_transaction === 1,
      lastAutoStartedScenarioKey: row.last_auto_started_scenario_key,
      scenarioPosition: deserializeScenarioPosition(row.scenario_position_json),
    };
  }

  save(
    cpId: string,
    connectorId: number,
    snapshot: ConnectorRuntimeSnapshot,
  ): void {
    const { sql, params } = buildUpsert(
      "connector_runtime",
      [
        ["cp_id", cpId],
        ["connector_id", connectorId],
        ["status", snapshot.status],
        ["availability", snapshot.availability],
        ["scheduled_availability", snapshot.scheduledAvailability],
        ["transaction_json", serializeTransaction(snapshot.transaction)],
        [
          "cable_plugged",
          snapshot.cablePlugged === undefined
            ? null
            : snapshot.cablePlugged
              ? 1
              : 0,
        ],
        ["facts_json", snapshot.facts ? JSON.stringify(snapshot.facts) : null],
        ["meter_value_wh", snapshot.meterValueWh],
        ["soc_percent", snapshot.socPercent],
        [
          "soc_awaits_next_transaction",
          snapshot.socAwaitsNextTransaction ? 1 : 0,
        ],
        ["last_auto_started_scenario_key", snapshot.lastAutoStartedScenarioKey],
        [
          "scenario_position_json",
          serializeScenarioPosition(snapshot.scenarioPosition ?? null),
        ],
        ["updated_at", new Date().toISOString()],
      ],
      ["cp_id", "connector_id"],
    );
    // One transaction: the row without the history and the history rows
    // commit together, so a crash never leaves one without the other.
    withTransaction(this.database, () => {
      this.database.run(sql, params);
      this.saveHistory(cpId, connectorId, snapshot.transaction);
    });
  }

  delete(cpId: string, connectorId: number): void {
    withTransaction(this.database, () => {
      this.database.run(
        "DELETE FROM connector_runtime WHERE cp_id = ? AND connector_id = ?",
        [cpId, connectorId],
      );
      this.clearHistory(cpId, connectorId);
    });
  }

  deleteByCpId(cpId: string): void {
    withTransaction(this.database, () => {
      this.database.run("DELETE FROM connector_runtime WHERE cp_id = ?", [
        cpId,
      ]);
      this.database.run("DELETE FROM tx_ended_samples WHERE cp_id = ?", [cpId]);
    });
  }

  /**
   * #1049: the transaction-end meter history is stored append-only in
   * `tx_ended_samples`, not inside `transaction_json`, which every meter change
   * rewrites. What the table holds is the prefix of the history already
   * written: a save appends the entries after it. When the table is not a
   * prefix of the history (the first save after a restart of a database that
   * kept the history inside `transaction_json`, the thinning at the cap, a
   * new transaction), the connector's rows are rewritten once. Nothing is
   * kept once the transaction is gone, a PowerLoss stop included.
   */
  private saveHistory(
    cpId: string,
    connectorId: number,
    transaction: Transaction | null,
  ): void {
    const history = transaction?.txEndedSamples ?? [];
    if (history.length === 0) {
      this.clearHistory(cpId, connectorId);
      return;
    }
    const stored = this.database.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM tx_ended_samples WHERE cp_id = ? AND connector_id = ?",
      [cpId, connectorId],
    );
    const n = stored?.n ?? 0;
    let from = 0;
    if (n > 0 && n <= history.length) {
      const last = this.database.get<{ sample_json: string }>(
        "SELECT sample_json FROM tx_ended_samples WHERE cp_id = ? AND connector_id = ? AND seq = ?",
        [cpId, connectorId, n - 1],
      );
      if (last && last.sample_json === JSON.stringify(history[n - 1])) from = n;
    }
    if (from === 0 && n > 0) this.clearHistory(cpId, connectorId);
    for (let seq = from; seq < history.length; seq++) {
      this.database.run(
        "INSERT INTO tx_ended_samples (cp_id, connector_id, seq, sample_json) VALUES (?, ?, ?, ?)",
        [cpId, connectorId, seq, JSON.stringify(history[seq])],
      );
    }
  }

  private clearHistory(cpId: string, connectorId: number): void {
    this.database.run(
      "DELETE FROM tx_ended_samples WHERE cp_id = ? AND connector_id = ?",
      [cpId, connectorId],
    );
  }

  /** The history of the restored transaction: the table's rows when it has
   *  any, else what a database written before #1049 kept in
   *  `transaction_json`. */
  private withHistory(
    cpId: string,
    connectorId: number,
    transaction: Transaction | null,
  ): Transaction | null {
    if (!transaction) return null;
    const rows = this.database.all<{ sample_json: string }>(
      "SELECT sample_json FROM tx_ended_samples WHERE cp_id = ? AND connector_id = ? ORDER BY seq",
      [cpId, connectorId],
    );
    if (rows.length === 0) return transaction;
    const samples: TxEndedSample[] = [];
    for (const row of rows) {
      try {
        samples.push(JSON.parse(row.sample_json) as TxEndedSample);
      } catch {
        // A row this build cannot read is skipped, as a damaged
        // transaction_json is (the history is best effort).
      }
    }
    return { ...transaction, txEndedSamples: samples };
  }
}

function serializeTransaction(tx: Transaction | null): string | null {
  if (!tx) return null;
  // JSON.stringify hands Date instances to toISOString — sufficient for
  // startTime / stopTime. We never round-trip Date instances through
  // localStorage at this point, so collapsing them to strings is fine.
  // #1049: the history has a table of its own.
  const { txEndedSamples: _history, ...rest } = tx;
  void _history;
  return JSON.stringify(rest);
}

function deserializeTransaction(
  raw: string | null,
  cpId: string,
  connectorId: number,
): Transaction | null {
  if (raw == null) return null;
  // A row that cannot be read restores no transaction; say so, because the
  // CSMS may still hold that transaction open.
  const reject = (why: string): null => {
    console.warn(
      `[state] ${cpId} connector ${connectorId}: the stored transaction is ${why}; restoring none`,
    );
    return null;
  };
  let parsed: Transaction;
  try {
    parsed = JSON.parse(raw) as Transaction;
  } catch {
    return reject("not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return reject("not a JSON object");
  }
  // Restore Date instances stripped by serializeTransaction above.
  if (parsed.startTime && !(parsed.startTime instanceof Date)) {
    parsed.startTime = new Date(parsed.startTime as unknown as string);
  }
  if (parsed.stopTime && !(parsed.stopTime instanceof Date)) {
    parsed.stopTime = new Date(parsed.stopTime as unknown as string);
  }
  if (
    !(parsed.startTime instanceof Date) ||
    !Number.isFinite(parsed.startTime.getTime())
  ) {
    return reject("missing a valid startTime");
  }
  return parsed;
}

function serializeScenarioPosition(
  pos: ScenarioPositionSnapshot | null,
): string | null {
  if (!pos) return null;
  return JSON.stringify(pos);
}

function deserializeScenarioPosition(
  raw: string | null,
): ScenarioPositionSnapshot | null {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ScenarioPositionSnapshot>;
    // Light shape validation: reject silently if the row was hand-edited
    // or written by some future shape we don't recognise. Returning null
    // is equivalent to "no resume info; start from top" — the safe
    // fallback.
    if (
      typeof parsed.scenarioKey !== "string" ||
      !Array.isArray(parsed.executedNodes)
    ) {
      return null;
    }
    return {
      scenarioKey: parsed.scenarioKey,
      lastCompletedNodeId:
        typeof parsed.lastCompletedNodeId === "string"
          ? parsed.lastCompletedNodeId
          : null,
      executedNodes: parsed.executedNodes.filter(
        (n): n is string => typeof n === "string",
      ),
    };
  } catch {
    return null;
  }
}
