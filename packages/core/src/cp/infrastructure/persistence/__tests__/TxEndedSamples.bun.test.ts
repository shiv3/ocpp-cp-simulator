// Runs under `bun test`: the SQLite implementation uses the `bun:sqlite` built-in.
import { afterEach, describe, expect, it } from "bun:test";

import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { SqliteConnectorRuntimeRepository } from "../SqliteConnectorRuntimeRepository";
import { runMigrations } from "../schema";
import { createChargePoint } from "../../charge-point/createChargePoint";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type {
  Transaction,
  TxEndedSample,
} from "../../../domain/connector/Transaction";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

/**
 * #1049: the transaction-end meter history is stored append-only in
 * `tx_ended_samples`, not inside `connector_runtime.transaction_json`.
 */

const CP = "CP-1049";
const opened: BunSqliteDatabase[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function openDb(): BunSqliteDatabase {
  const db = BunSqliteDatabase.open(":memory:");
  opened.push(db);
  return db;
}

function station(): ChargePoint {
  const cp = createChargePoint(
    CP,
    DefaultBootNotification,
    1,
    "ws://csms.example/ocpp",
    null,
    null,
    null,
    {},
    [],
    "OCPP-2.0.1",
    {},
  );
  cp.events.on("error", () => undefined);
  return cp;
}

const sample = (i: number, extra: object = {}): TxEndedSample => ({
  timestamp: new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString(),
  kind: i === 0 ? "begin" : "periodic",
  sampledValue: [
    {
      value: String(i * 10),
      context: i === 0 ? "Transaction.Begin" : "Sample.Periodic",
      measurand: "Energy.Active.Import.Register",
      unit: "Wh",
      ...extra,
    },
  ],
});

function startTransaction(cp: ChargePoint, history: TxEndedSample[] = []) {
  const connector = cp.getConnector(1)!;
  connector.beginTransaction({
    id: 5,
    connectorId: 1,
    tagId: "TAG",
    meterStart: 0,
    meterStop: null,
    startTime: new Date(Date.UTC(2030, 0, 1)),
    stopTime: null,
    meterSent: false,
    ...(history.length > 0 && { txEndedSamples: history }),
  } as Transaction);
  return connector;
}

const rows = (db: BunSqliteDatabase) =>
  db.all<{ seq: number }>(
    "SELECT seq FROM tx_ended_samples WHERE cp_id = ? AND connector_id = 1 ORDER BY seq",
    [CP],
  );
const txJson = (db: BunSqliteDatabase) =>
  db.get<{ transaction_json: string | null }>(
    "SELECT transaction_json FROM connector_runtime WHERE cp_id = ? AND connector_id = 1",
    [CP],
  )?.transaction_json ?? null;

/** What the daemon does on every connector change: persist the snapshot. */
function persist(repo: SqliteConnectorRuntimeRepository, cp: ChargePoint) {
  repo.save(CP, 1, { ...cp.getConnector(1)!.snapshotRuntime() });
}

describe("transaction-end history storage (#1049)", () => {
  it("appends each entry once and keeps the history out of transaction_json", () => {
    const db = openDb();
    const inserts: string[] = [];
    const run = db.run.bind(db);
    db.run = (sql: string, params?: never) => {
      if (sql.startsWith("INSERT INTO tx_ended_samples")) inserts.push(sql);
      return run(sql, params);
    };
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const connector = startTransaction(cp);
    persist(repo, cp);
    const history: TxEndedSample[] = [];
    for (let i = 0; i < 25; i++) {
      history.push(sample(i));
      connector.patchTransaction({ txEndedSamples: [...history] });
      persist(repo, cp);
    }
    expect(inserts).toHaveLength(25);
    expect(rows(db).map((r) => r.seq)).toEqual([...Array(25).keys()]);
    expect(txJson(db)).not.toContain("txEndedSamples");
    expect(txJson(db)).toContain('"tagId":"TAG"');
    cp.dispose();
  });

  it("restores the history after a daemon restart", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const history = [sample(0), sample(1), sample(2)];
    startTransaction(cp, history);
    persist(repo, cp);

    const restarted = station();
    const snapshot = new SqliteConnectorRuntimeRepository(db).load(CP, 1)!;
    restarted.getConnector(1)!.restoreRuntimeSnapshot(snapshot);
    expect(restarted.getConnector(1)!.transaction?.txEndedSamples).toEqual(
      history,
    );
    // The restored transaction goes on appending after the stored rows.
    const next = [...history, sample(3)];
    restarted.getConnector(1)!.patchTransaction({ txEndedSamples: next });
    persist(new SqliteConnectorRuntimeRepository(db), restarted);
    expect(rows(db)).toHaveLength(4);
    cp.dispose();
    restarted.dispose();
  });

  it("still restores a history kept inside transaction_json by an older build, and moves it on the next save", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const history = [sample(0), sample(1)];
    startTransaction(cp, history);
    const snapshot = cp.getConnector(1)!.snapshotRuntime();
    // The row as the previous schema wrote it: the whole transaction, history in.
    db.run(
      "INSERT INTO connector_runtime (cp_id, connector_id, status, availability, transaction_json, meter_value_wh, updated_at) VALUES (?, 1, ?, ?, ?, 0, ?)",
      [
        CP,
        snapshot.status,
        snapshot.availability,
        JSON.stringify({ ...snapshot.transaction, txEndedSamples: history }),
        new Date().toISOString(),
      ],
    );
    expect(rows(db)).toHaveLength(0);
    const loaded = repo.load(CP, 1)!;
    expect(loaded.transaction?.txEndedSamples).toEqual(history);

    repo.save(CP, 1, loaded);
    expect(rows(db)).toHaveLength(2);
    expect(txJson(db)).not.toContain("txEndedSamples");
    expect(repo.load(CP, 1)!.transaction?.txEndedSamples).toEqual(history);
    cp.dispose();
  });

  it("rewrites the rows when the history is thinned or a new transaction starts", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const connector = startTransaction(
      cp,
      [0, 1, 2, 3, 4].map((i) => sample(i)),
    );
    persist(repo, cp);
    // E06.FR.13 thinning: every other intermediate entry goes.
    const thinned = [0, 2, 4, 5].map((i) => sample(i));
    connector.patchTransaction({ txEndedSamples: thinned });
    persist(repo, cp);
    expect(repo.load(CP, 1)!.transaction?.txEndedSamples).toEqual(thinned);
    expect(rows(db)).toHaveLength(4);
    // A new transaction starts a history of its own.
    connector.patchTransaction({ txEndedSamples: [sample(0, { value: "9" })] });
    persist(repo, cp);
    expect(repo.load(CP, 1)!.transaction?.txEndedSamples).toEqual([
      sample(0, { value: "9" }),
    ]);
    expect(rows(db)).toHaveLength(1);
    cp.dispose();
  });

  it("keeps signed values with the history, and the signed begin reading in transaction_json", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const signed = {
      signedMeterValue: {
        signedMeterData: "T0NNRnx7fQ==",
        signingMethod: "",
        encodingMethod: "OCMF",
        publicKey: "04ab",
      },
    };
    const history = [sample(0, signed), sample(1, signed)];
    const connector = startTransaction(cp, history);
    connector.patchTransaction({ signedBeginOcmf: "OCMF|{}" } as never);
    persist(repo, cp);
    expect(txJson(db)).toContain("OCMF|{}");

    const loaded = repo.load(CP, 1)!;
    expect(loaded.transaction?.txEndedSamples).toEqual(history);
    expect(
      (
        loaded.transaction?.txEndedSamples?.[1]?.sampledValue[0] as never as {
          signedMeterValue: unknown;
        }
      ).signedMeterValue,
    ).toEqual(signed.signedMeterValue);
    cp.dispose();
  });

  it("deletes the rows when the transaction ends, a PowerLoss stop included", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const connector = startTransaction(cp, [sample(0), sample(1)]);
    // The daemon's forwarder: every transactionChange persists the snapshot.
    connector.events.on("transactionChange", () => persist(repo, cp));
    persist(repo, cp);
    expect(rows(db)).toHaveLength(2);

    cp.stopTransaction(connector, "PowerLoss", {
      triggerReason: "AbnormalCondition",
      stoppedReason: "PowerLoss",
    });
    expect(connector.transaction).toBeNull();
    expect(rows(db)).toHaveLength(0);
    expect(repo.load(CP, 1)!.transaction).toBeNull();
    cp.dispose();
  });

  it("delete and deleteByCpId drop the rows too", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    startTransaction(cp, [sample(0)]);
    persist(repo, cp);
    repo.delete(CP, 1);
    expect(rows(db)).toHaveLength(0);
    persist(repo, cp);
    expect(rows(db)).toHaveLength(1);
    repo.deleteByCpId(CP);
    expect(rows(db)).toHaveLength(0);
    cp.dispose();
  });

  it("save is atomic: an insert failing halfway leaves the previous state restorable", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const old = [sample(0), sample(1)];
    const connector = startTransaction(cp, old);
    persist(repo, cp);

    // A new history that is not an extension (rewrite) and fails on its 3rd row.
    connector.patchTransaction({
      txEndedSamples: [0, 1, 2, 3].map((i) => sample(i, { value: "x" })),
    });
    const run = db.run.bind(db);
    let inserts = 0;
    db.run = (sql: string, params?: never) => {
      if (sql.startsWith("INSERT INTO tx_ended_samples") && ++inserts === 3) {
        throw new Error("disk full");
      }
      return run(sql, params);
    };
    expect(() => persist(repo, cp)).toThrow("disk full");
    db.run = run;

    expect(rows(db)).toHaveLength(2);
    expect(repo.load(CP, 1)!.transaction?.txEndedSamples).toEqual(old);
    cp.dispose();
  });

  it("a failed move of a pre-v33 row keeps the history in transaction_json", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    const history = [sample(0), sample(1), sample(2)];
    startTransaction(cp, history);
    const snapshot = cp.getConnector(1)!.snapshotRuntime();
    db.run(
      "INSERT INTO connector_runtime (cp_id, connector_id, status, availability, transaction_json, meter_value_wh, updated_at) VALUES (?, 1, ?, ?, ?, 0, ?)",
      [
        CP,
        snapshot.status,
        snapshot.availability,
        JSON.stringify({ ...snapshot.transaction, txEndedSamples: history }),
        new Date().toISOString(),
      ],
    );
    const loaded = repo.load(CP, 1)!;
    const run = db.run.bind(db);
    let inserts = 0;
    db.run = (sql: string, params?: never) => {
      if (sql.startsWith("INSERT INTO tx_ended_samples") && ++inserts === 2) {
        throw new Error("killed");
      }
      return run(sql, params);
    };
    expect(() => repo.save(CP, 1, loaded)).toThrow("killed");
    db.run = run;
    // Nothing was stripped from transaction_json, nothing half written.
    expect(txJson(db)).toContain("txEndedSamples");
    expect(rows(db)).toHaveLength(0);
    expect(repo.load(CP, 1)!.transaction?.txEndedSamples).toEqual(history);
    cp.dispose();
  });

  it("restores a row of a schema v32 database after the migration", () => {
    const db = openDb();
    const cp = station();
    const history = [sample(0), sample(1)];
    startTransaction(cp, history);
    const snapshot = cp.getConnector(1)!.snapshotRuntime();
    // A v32 database: no tx_ended_samples table, the history in transaction_json.
    db.exec("DROP TABLE tx_ended_samples");
    db.run("UPDATE schema_meta SET value = '32' WHERE key = 'version'");
    db.run(
      "INSERT INTO connector_runtime (cp_id, connector_id, status, availability, transaction_json, meter_value_wh, updated_at) VALUES (?, 1, ?, ?, ?, 0, ?)",
      [
        CP,
        snapshot.status,
        snapshot.availability,
        JSON.stringify({ ...snapshot.transaction, txEndedSamples: history }),
        new Date().toISOString(),
      ],
    );
    runMigrations(db);
    const repo = new SqliteConnectorRuntimeRepository(db);
    expect(repo.load(CP, 1)!.transaction?.txEndedSamples).toEqual(history);
    repo.save(CP, 1, repo.load(CP, 1)!);
    expect(rows(db)).toHaveLength(2);
    cp.dispose();
  });

  it("nests inside a caller's transaction", () => {
    const db = openDb();
    const repo = new SqliteConnectorRuntimeRepository(db);
    const cp = station();
    startTransaction(cp, [sample(0)]);
    db.exec("BEGIN IMMEDIATE TRANSACTION");
    persist(repo, cp);
    db.exec("ROLLBACK");
    expect(rows(db)).toHaveLength(0);
    persist(repo, cp);
    expect(rows(db)).toHaveLength(1);
    cp.dispose();
  });
});
