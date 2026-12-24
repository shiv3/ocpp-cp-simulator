// The import of a snapshot file into the stored state of a station (#1085,
// M11 B2): checked before anything changes, one transaction, replace or refuse.
import { afterEach, describe, expect, it } from "bun:test";
import { SnapshotRefusal } from "../../../../station-kernel/snapshot";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Database } from "../../../domain/persistence/Database";
import { RepositoryStationStore } from "../../../domain/persistence/RepositoryStationStore";
import { snapshotFileOf } from "../../../domain/persistence/snapshotFile";
import type {
  StationChange,
  StationStore,
} from "../../../domain/persistence/StationStore";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { createChargePointRepositories } from "../createChargePointRepositories";
import { importSnapshotFile } from "../importSnapshot";
import olderFile from "./fixtures/snapshot-file-schema1.json";

const KEY = "correct-horse-battery-staple";
const opened: BunSqliteDatabase[] = [];
const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
  for (const db of opened.splice(0)) db.close();
});

const database = (): BunSqliteDatabase => {
  const db = BunSqliteDatabase.open(":memory:");
  opened.push(db);
  return db;
};

function station(
  id: string,
  connectors = 2,
  version = "OCPP-1.6J",
  db: Database | null = null,
): ChargePoint {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    connectors,
    "ws://127.0.0.1:9/",
    null,
    null,
    db,
    {},
    [],
    version,
    {},
  );
  cp.events.on("error", () => undefined);
  stations.push(cp);
  return cp;
}

/** A station with something of everything the import writes. */
function source(): ChargePoint {
  const cp = station("CP-SRC");
  cp.configuration.applyChange("HeartbeatInterval", "120");
  cp.configuration.applyChange("AuthorizationKey", KEY);
  cp.getConnector(1)!.meterValue = 900;
  return cp;
}

const target = (
  cpId: string,
  connectorIds = [1, 2],
  ocppVersion = "OCPP-1.6J",
) => ({
  cpId,
  ocppVersion,
  connectorIds,
});

const storeOf = (db: Database, cpId: string): StationStore =>
  new RepositoryStationStore(createChargePointRepositories(cpId, db), cpId);

/** Every row of the tables an import writes, for comparing before and after. */
function dump(db: Database): unknown {
  const tables = [
    "connector_runtime",
    "connector_settings",
    "engine_state",
    "pending_messages",
    "authorization_cache",
    "local_auth_list",
    "variable_monitors",
    "configuration",
    "kv",
  ];
  return Object.fromEntries(
    tables.map((t) => [t, db.all(`SELECT * FROM ${t}`)]),
  );
}

const refusal = (run: () => unknown): SnapshotRefusal => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SnapshotRefusal);
    return error as SnapshotRefusal;
  }
  throw new Error("not refused");
};

describe("importing a snapshot file", () => {
  it("writes the station's state into a station that holds none", () => {
    const file = snapshotFileOf(source(), "1.2.3");
    const db = database();
    importSnapshotFile(db, target("CP-NEW"), file);
    const store = storeOf(db, "CP-NEW");
    expect(store.loadConnector(1)).toMatchObject({ meterValueWh: 900 });
    expect(store.overrides()).toContainEqual({
      key: "HeartbeatInterval",
      value: "120",
    });
    expect(store.loadEngine()).not.toBeNull();
  });

  it("does not carry the secret by default, and does when it is asked for", () => {
    const plain = snapshotFileOf(source(), "1.2.3");
    expect(JSON.stringify(plain)).not.toContain(KEY);
    expect(plain.snapshot.withheld).toContain("variables.AuthorizationKey");
    expect(plain.includesSecrets).toBe(false);
    const db = database();
    const report = importSnapshotFile(db, target("CP-NEW"), plain);
    expect(report.missingSecrets).toEqual(["variables.AuthorizationKey"]);
    expect(
      storeOf(db, "CP-NEW")
        .overrides()
        .some((row) => row.key === "AuthorizationKey"),
    ).toBe(false);

    const full = snapshotFileOf(source(), "1.2.3", true);
    expect(full.includesSecrets).toBe(true);
    const db2 = database();
    importSnapshotFile(db2, target("CP-NEW"), full);
    expect(storeOf(db2, "CP-NEW").overrides()).toContainEqual({
      key: "AuthorizationKey",
      value: JSON.stringify(KEY),
    });
  });

  it("names what is not portable and what identifies in the file itself", () => {
    const file = snapshotFileOf(source(), "1.2.3");
    expect(file.notPortable.join(" ")).toContain("private keys");
    expect(file.notPortable.join(" ")).toContain("SIM pin");
    expect(file.identifying.join(" ")).toContain("idTags");
  });

  it("refuses a station that holds a state, unless asked to replace", () => {
    const file = snapshotFileOf(source(), "1.2.3");
    const db = database();
    importSnapshotFile(db, target("CP-NEW"), file);
    const before = dump(db);
    const error = refusal(() => importSnapshotFile(db, target("CP-NEW"), file));
    expect(error.reason).toBe("existingState");
    expect(dump(db)).toEqual(before);
  });

  it("replaces everything the snapshot covers, the rows it has nothing for included", () => {
    const file = snapshotFileOf(source(), "1.2.3");
    const db = database();
    const store = storeOf(db, "CP-OLD");
    // What the station holds and the snapshot does not have.
    store.changed({
      slice: "configuration",
      key: "MeterValueSampleInterval",
      value: "30",
    });
    store.changed({
      slice: "modem",
      document: JSON.stringify({ v: 1, present: true }),
    });
    store.changed({
      slice: "connectorSettings",
      connectorId: 2,
      availability: "Inoperative",
    });
    store.changed({
      slice: "outbox",
      insert: {
        messageId: "old",
        action: "StopTransaction",
        connectorId: 1,
        payload: "{}",
        attempts: 0,
        createdAt: "2030-01-01T00:00:00.000Z",
        seq: 1,
      },
    });
    importSnapshotFile(db, target("CP-OLD"), file, { replace: true });
    expect(store.overrides().map((r) => r.key)).not.toContain(
      "MeterValueSampleInterval",
    );
    expect(store.load().modem).toBeNull();
    expect(store.loadOutbox()).toEqual([]);
    // Connector 2's flag is the snapshot's (Operative), not the old one.
    expect(store.loadAvailability(2)).toBe("Operative");
    expect(store.loadConnector(1)).toMatchObject({ meterValueWh: 900 });
  });

  it("leaves the rows as they were when a write fails in the middle", () => {
    const file = snapshotFileOf(source(), "1.2.3");
    const db = database();
    const first = storeOf(db, "CP-OLD");
    first.changed({
      slice: "configuration",
      key: "MeterValueSampleInterval",
      value: "30",
    });
    first.changed({
      slice: "connectorSettings",
      connectorId: 2,
      availability: "Inoperative",
    });
    const before = dump(db);
    // How many writes a whole import makes, on a copy of the same station.
    let total = 0;
    const scratch = database();
    importSnapshotFile(scratch, target("CP-OLD"), file, {}, (d, cpId) => {
      const real = storeOf(d, cpId);
      return new Proxy(real, {
        get(inner, prop, receiver) {
          if (prop !== "changed") return Reflect.get(inner, prop, receiver);
          return (change: StationChange) => {
            total++;
            inner.changed(change);
          };
        },
      });
    });
    expect(total).toBeGreaterThan(3);
    for (const failAt of [1, Math.ceil(total / 2), total]) {
      let n = 0;
      const throwing = (d: Database, cpId: string): StationStore => {
        const real = storeOf(d, cpId);
        return new Proxy(real, {
          get(inner, prop, receiver) {
            if (prop !== "changed") return Reflect.get(inner, prop, receiver);
            return (change: StationChange) => {
              if (++n === failAt) throw new Error("disk full");
              inner.changed(change);
            };
          },
        });
      };
      expect(() =>
        importSnapshotFile(
          db,
          target("CP-OLD"),
          file,
          { replace: true },
          throwing,
        ),
      ).toThrow("disk full");
      expect(n).toBe(failAt);
      expect(dump(db)).toEqual(before);
    }
  });

  it("refuses another OCPP version, another topology and a newer schema, each in its own words", () => {
    const file = snapshotFileOf(source(), "1.2.3");
    const db = database();
    const before = dump(db);
    const messages = [
      refusal(() =>
        importSnapshotFile(db, target("C", [1, 2], "OCPP-2.0.1"), file),
      ),
      refusal(() => importSnapshotFile(db, target("C", [1]), file)),
      refusal(() =>
        importSnapshotFile(db, target("C"), {
          ...file,
          schema: file.schema + 1,
        }),
      ),
      refusal(() => importSnapshotFile(db, target("C"), { hello: "world" })),
    ];
    expect(messages.map((m) => m.reason)).toEqual([
      "otherVersion",
      "otherTopology",
      "newerSchema",
      "malformed",
    ]);
    expect(new Set(messages.map((m) => m.message)).size).toBe(4);
    expect(dump(db)).toEqual(before);
  });

  it("imports a file written before a file could name EVSEs (#628), as it did", () => {
    const db = database();
    importSnapshotFile(db, target("C"), olderFile);
    const stored = storeOf(db, "C");
    expect(stored.loadAvailability(1)).toBe("Operative");
    expect(stored.loadAvailability(2)).toBe("Inoperative");
    // One connector per EVSE: no level but the connector's own is stored.
    expect(stored.loadAvailability(0)).toBeNull();
    expect(stored.loadEvseAvailability(2)).toBeNull();
    expect(
      stored.overrides().find((row) => row.key === "HeartbeatInterval")?.value,
    ).toBe("120");
  });

  it("brings no open session and no waiting message along unless asked to", () => {
    const file = JSON.parse(JSON.stringify(snapshotFileOf(source(), "1.2.3")));
    const runtime = (
      file.snapshot.connectors!.data as Record<
        string,
        { runtime: Record<string, unknown> }
      >
    )["1"].runtime;
    runtime.status = "Charging";
    runtime.transaction = {
      id: 7,
      startTime: "2030-01-01T00:00:00.000Z",
      stopTime: null,
    };
    (file.snapshot.outbox as { data: unknown }).data = [
      {
        messageId: "m",
        action: "StopTransaction",
        connectorId: 1,
        payload: { transactionId: 7 },
        attempts: 0,
        createdAt: "2030-01-01T00:00:00.000Z",
        seq: 1,
      },
    ];
    const db = database();
    const report = importSnapshotFile(db, target("CP-NEW"), file);
    expect(report.droppedOpenSessions).toEqual([1]);
    expect(report.droppedMessages).toBe(1);
    const store = storeOf(db, "CP-NEW");
    expect(store.loadConnector(1)?.transaction).toBeNull();
    expect(store.loadOutbox()).toEqual([]);

    const db2 = database();
    importSnapshotFile(db2, target("CP-NEW"), file, {
      keepOpenSession: true,
      keepWaitingMessages: true,
    });
    expect(storeOf(db2, "CP-NEW").loadConnector(1)?.transaction).toMatchObject({
      id: 7,
    });
    expect(storeOf(db2, "CP-NEW").loadOutbox()).toHaveLength(1);
  });

  describe("a dropped session leaves the rest of the connector as it was", () => {
    /** A file whose connector 1 has an open session over `change`. */
    function withSession(change: Record<string, unknown>) {
      const file = JSON.parse(
        JSON.stringify(snapshotFileOf(source(), "1.2.3")),
      );
      const runtime = file.snapshot.connectors.data["1"].runtime;
      runtime.status = "Charging";
      runtime.facts = {
        ...runtime.facts,
        withdrawn: false,
        inSession: true,
        energyTransfer: "charging",
      };
      runtime.cablePlugged = true;
      runtime.transaction = {
        id: 7,
        startTime: "2030-01-01T00:00:00.000Z",
        stopTime: null,
      };
      Object.assign(runtime, change);
      return file;
    }
    const stored = (db: Database) => storeOf(db, "CP-NEW").loadConnector(1)!;

    it("keeps an Inoperative connector Unavailable", () => {
      const db = database();
      const file = withSession({
        availability: "Inoperative",
        facts: {
          ...withSession({}).snapshot.connectors.data["1"].runtime.facts,
          inoperativeOverridden: true,
        },
      });
      importSnapshotFile(db, target("CP-NEW"), file);
      expect(stored(db)).toMatchObject({
        status: "Unavailable",
        availability: "Inoperative",
        transaction: null,
      });
    });

    it("applies a change scheduled for the end of the session, and says so", () => {
      const db = database();
      const report = importSnapshotFile(
        db,
        target("CP-NEW"),
        withSession({ scheduledAvailability: "Inoperative" }),
      );
      expect(report.appliedAvailability).toEqual([1]);
      expect(stored(db)).toMatchObject({
        status: "Unavailable",
        availability: "Inoperative",
        scheduledAvailability: null,
      });
      expect(storeOf(db, "CP-NEW").loadAvailability(1)).toBe("Inoperative");
    });

    it("keeps a fault, with the session gone", () => {
      const db = database();
      const base = withSession({}).snapshot.connectors.data["1"].runtime.facts;
      importSnapshotFile(
        db,
        target("CP-NEW"),
        withSession({
          status: "Faulted",
          facts: { ...base, faulted: true },
        }),
      );
      expect(stored(db)).toMatchObject({
        status: "Faulted",
        transaction: null,
      });
    });

    it("leaves no stop samples of the dropped session behind", () => {
      const db = database();
      db.run(
        "INSERT INTO tx_ended_samples (cp_id, connector_id, seq, sample_json) VALUES ('CP-NEW', 1, 0, '{}')",
      );
      importSnapshotFile(db, target("CP-NEW"), withSession({}));
      expect(db.all("SELECT * FROM tx_ended_samples")).toEqual([]);
    });
  });

  it("treats a station that was only created as new", () => {
    const db = database();
    station("CP-FRESH", 2, "OCPP-1.6J", db);
    importSnapshotFile(
      db,
      target("CP-FRESH"),
      snapshotFileOf(source(), "1.2.3"),
    );
    expect(storeOf(db, "CP-FRESH").loadConnector(1)).not.toBeNull();
  });
});
