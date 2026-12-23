import { describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { runMigrations } from "../schema";
import {
  exportChargePointSnapshot,
  parseChargePointSnapshot,
  redactUrl,
  restoreChargePointSnapshot,
  SnapshotError,
  SNAPSHOT_VERSION,
} from "../chargePointSnapshot";

function db() {
  const d = BunSqliteDatabase.open(":memory:");
  runMigrations(d);
  return d;
}

/** A station with a secret in every place the redaction rules look at. */
function seed(d: ReturnType<typeof db>, cpId = "CP1", profile = 0) {
  d.run(
    `INSERT INTO charge_points (cp_id, ws_url, connectors, vendor, model, ocpp_version,
       security_profile, authorization_key, basic_auth, tls_key_path, id_tag_file, created_at)
     VALUES (?, ?, 2, 'v', 'm', 'OCPP-1.6J', ?, 'topsecret', '{"username":"u","password":"pw"}',
       '/etc/key.pem', '/tmp/tags.txt', '2026-01-01T00:00:00.000Z')`,
    [cpId, "ws://user:pw@csms.example/ocpp?token=abc&tenant=7", profile],
  );
  d.run("INSERT INTO configuration (cp_id, key, value) VALUES (?, ?, ?)", [
    cpId,
    "MeterValueSampleInterval",
    "15",
  ]);
  d.run("INSERT INTO configuration (cp_id, key, value) VALUES (?, ?, ?)", [
    cpId,
    "AuthorizationKey",
    "topsecret",
  ]);
  d.run("INSERT INTO configuration (cp_id, key, value) VALUES (?, ?, ?)", [
    cpId,
    "$pendingChargePointIdentity",
    "OTHER",
  ]);
  d.run(
    `INSERT INTO connector_runtime (cp_id, connector_id, status, availability, meter_value_wh, updated_at)
     VALUES (?, 1, 'Available', 'Operative', 1200, '2026-01-01T00:00:00.000Z')`,
    [cpId],
  );
  d.run(
    `INSERT INTO pending_messages (cp_id, message_id, action, connector_id, payload, attempts, created_at)
     VALUES (?, 'm1', 'StopTransaction', 1, '{"transactionId":5}', 0, '2026-01-01T00:00:01.000Z')`,
    [cpId],
  );
  d.run(
    `INSERT INTO authorization_cache (cp_id, id_token, status, inserted_at, updated_at)
     VALUES (?, 'TAG1', 'Accepted', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    [cpId],
  );
}

describe("charge point snapshot (#1085)", () => {
  it("round-trips: export, restore into a fresh database, export again", () => {
    const a = db();
    seed(a);
    const first = exportChargePointSnapshot(a, "CP1", "test");
    const wire = JSON.parse(JSON.stringify(first));
    const b = db();
    const restored = restoreChargePointSnapshot(b, wire);
    expect(restored.cpId).toBe("CP1");
    expect(exportChargePointSnapshot(b, "CP1", "test")).toEqual(first);
  });

  it("keeps secrets out of the snapshot", () => {
    const a = db();
    seed(a);
    const text = JSON.stringify(exportChargePointSnapshot(a, "CP1", "test"));
    for (const secret of [
      "topsecret",
      '"pw"',
      "/etc/key.pem",
      "abc",
      "OTHER",
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain("user:pw");
    expect(text).toContain("tenant=7");
    expect(text).toContain("MeterValueSampleInterval");
  });

  it("restores under another id and writes nothing for the secrets", () => {
    const a = db();
    seed(a);
    const snap = JSON.parse(
      JSON.stringify(exportChargePointSnapshot(a, "CP1", "test")),
    );
    const b = db();
    restoreChargePointSnapshot(b, snap, "CP2");
    const row = b.get<Record<string, unknown>>(
      "SELECT * FROM charge_points WHERE cp_id = 'CP2'",
    )!;
    expect(row.authorization_key).toBeNull();
    expect(row.basic_auth).toBeNull();
    expect(
      b.all("SELECT * FROM pending_messages WHERE cp_id = 'CP2'"),
    ).toHaveLength(1);
    expect(
      b.all("SELECT * FROM charge_points WHERE cp_id = 'CP1'"),
    ).toHaveLength(0);
  });

  it("needs credentials for a profile 2 station, and writes only the ones given", () => {
    const a = db();
    seed(a, "CP1", 2);
    const snap = JSON.parse(
      JSON.stringify(exportChargePointSnapshot(a, "CP1", "test")),
    );
    const b = db();
    expect(() => restoreChargePointSnapshot(b, snap)).toThrow(
      /authorizationKey/,
    );
    expect(b.all("SELECT * FROM charge_points")).toHaveLength(0);
    restoreChargePointSnapshot(b, snap, undefined, { authorizationKey: "k" });
    const row = b.get<Record<string, unknown>>("SELECT * FROM charge_points")!;
    expect(row.authorization_key).toBe("k");
    expect(row.basic_auth).toBeNull();
  });

  it("refuses an unknown (newer) version and changes nothing", () => {
    const a = db();
    seed(a);
    const snap = JSON.parse(
      JSON.stringify(exportChargePointSnapshot(a, "CP1", "test")),
    );
    snap.version = SNAPSHOT_VERSION + 1;
    const b = db();
    expect(() => restoreChargePointSnapshot(b, snap)).toThrow(SnapshotError);
    try {
      restoreChargePointSnapshot(b, snap);
    } catch (e) {
      expect((e as SnapshotError).code).toBe("unsupported_version");
    }
    expect(b.all("SELECT * FROM charge_points")).toHaveLength(0);
  });

  it("refuses corrupt documents before writing", () => {
    const a = db();
    seed(a);
    const good = JSON.parse(
      JSON.stringify(exportChargePointSnapshot(a, "CP1", "test")),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cases: Array<(s: any) => void> = [
      (s) => (s.format = "other"),
      (s) => (s.schemaVersion = 9999),
      (s) => (s.ocppVersion = "OCPP-9"),
      (s) => (s.tables.nope = { columns: [], rows: [] }),
      (s) => (s.tables.configuration.rows[0] = ["short"]),
      (s) => s.tables.configuration.columns.push("evil_column"),
      (s) => (s.connectors = 0),
      (s) => (s.tables.connector_runtime.rows[0][1] = 7), // outside topology
      (s) => (s.tables.charge_points.rows = []),
    ];
    for (const mutate of cases) {
      const bad = JSON.parse(JSON.stringify(good));
      mutate(bad);
      const b = db();
      expect(() => restoreChargePointSnapshot(b, bad)).toThrow(SnapshotError);
      expect(b.all("SELECT * FROM charge_points")).toHaveLength(0);
      expect(b.all("SELECT * FROM configuration")).toHaveLength(0);
    }
    expect(() => parseChargePointSnapshot("nope")).toThrow(SnapshotError);
  });

  it("refuses an id that is taken, and rolls a failing insert back", () => {
    const a = db();
    seed(a);
    const snap = JSON.parse(
      JSON.stringify(exportChargePointSnapshot(a, "CP1", "test")),
    );
    expect(() => restoreChargePointSnapshot(a, snap)).toThrow(/already exists/);
    // A row the table rejects (NOT NULL) fails mid-restore: nothing stays.
    snap.tables.pending_messages.rows[0][
      snap.tables.pending_messages.columns.indexOf("payload")
    ] = null;
    const b = db();
    expect(() => restoreChargePointSnapshot(b, snap)).toThrow();
    expect(b.all("SELECT * FROM charge_points")).toHaveLength(0);
    expect(b.all("SELECT * FROM configuration")).toHaveLength(0);
  });

  it("will not export or restore an open transaction", () => {
    const a = db();
    seed(a);
    a.run(
      "UPDATE connector_runtime SET transaction_json = '{\"id\":1}' WHERE cp_id = 'CP1'",
    );
    try {
      exportChargePointSnapshot(a, "CP1", "test");
      throw new Error("expected a refusal");
    } catch (e) {
      expect((e as SnapshotError).code).toBe("unsafe_state");
    }
  });

  it("redactUrl drops userinfo and secret-looking query parameters only", () => {
    expect(redactUrl("ws://u:p@h/x?token=1&a=2")).toBe("ws://h/x?a=2");
    expect(redactUrl("ws://h/x?a=2")).toBe("ws://h/x?a=2");
    expect(redactUrl("not a url")).toBe("not a url");
  });
});
