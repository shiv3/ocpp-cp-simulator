// Runs under `bun test` (bun:sqlite), not vitest.
import { describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { SqliteLocalAuthListRepository } from "../SqliteLocalAuthListRepository";
import { runMigrations, SCHEMA_VERSION } from "../schema";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type { Database } from "../../../domain/persistence/Database";
import type { LocalAuthListState } from "../../../../station-kernel/localAuthList";

const LIMITS = { localAuthListMaxLength: 100, sendLocalListMaxLength: 50 };

function chargePointOn(db: Database, cpId = "CP-LIST"): ChargePoint {
  return createChargePoint(
    cpId,
    DefaultBootNotification,
    1,
    "ws://localhost:8080",
    null,
    null,
    db,
    {},
    [],
    "OCPP-1.6J",
    {},
  );
}

const rowOf = (db: Database, cpId = "CP-LIST") =>
  db.get<{ version: number; entries: string }>(
    "SELECT version, entries FROM local_auth_list WHERE cp_id = ?",
    [cpId],
  );

describe("SqliteLocalAuthListRepository (D3)", () => {
  it("round-trips the list and its version per charge point", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const repo = new SqliteLocalAuthListRepository("CP1", db);
      expect(repo.load()).toBeNull();
      const state: LocalAuthListState = {
        version: 4,
        entries: {
          a: { status: "Accepted", parentIdTag: "P", expiryDate: "2030-01-01" },
          b: { status: "Blocked" },
        },
      };
      repo.save(state);
      repo.save(state);
      expect(repo.load()).toEqual(state);
      expect(new SqliteLocalAuthListRepository("CP2", db).load()).toBeNull();
      repo.save({ version: 5, entries: {} });
      expect(repo.load()).toEqual({ version: 5, entries: {} });
      repo.clear();
      expect(repo.load()).toBeNull();
    } finally {
      db.close();
    }
  });

  it("skips a row that no longer parses to a list", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const repo = new SqliteLocalAuthListRepository("CP1", db);
      for (const entries of ["not json", "[]", '{"a": 1}', '{"a": {}}']) {
        db.run(
          "INSERT OR REPLACE INTO local_auth_list (cp_id, version, entries) VALUES ('CP1', 3, ?)",
          [entries],
        );
        expect(repo.load()).toBeNull();
      }
    } finally {
      db.close();
    }
  });

  it("is created for a database stamped 34", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      db.exec("DROP TABLE local_auth_list");
      db.run("UPDATE schema_meta SET value = '34' WHERE key = 'version'");
      runMigrations(db);
      expect(rowOf(db)).toBeNull();
      const version = db.get<{ value: string }>(
        "SELECT value FROM schema_meta WHERE key = 'version'",
      );
      expect(Number(version?.value)).toBe(SCHEMA_VERSION);
    } finally {
      db.close();
    }
  });
});

describe("the local authorization list across a restart (D3)", () => {
  it("comes back with its entries and its version, in the station document", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const before = chargePointOn(db);
      expect(before.stationDocument.localAuthList).toBeUndefined();
      expect(
        before.localAuthListManager.applyFull(
          7,
          [
            { idTag: "AbC", idTagInfo: { status: "Accepted" } },
            {
              idTag: "XYZ",
              idTagInfo: { status: "Blocked", parentIdTag: "G" },
            },
          ],
          LIMITS,
        ),
      ).toBe("Accepted");
      expect(
        before.localAuthListManager.applyDifferential(
          8,
          [{ idTag: "xyz" }],
          LIMITS,
        ),
      ).toBe("Accepted");
      const document = before.stationDocument;
      before.dispose();

      const after = chargePointOn(db);
      expect(after.localAuthListManager.getVersion()).toBe(8);
      expect(after.localAuthListManager.size()).toBe(1);
      expect(after.localAuthListManager.getEntry("ABC")?.status).toBe(
        "Accepted",
      );
      expect(after.stationDocument.localAuthList).toEqual(
        document.localAuthList,
      );
      expect(
        JSON.parse(JSON.stringify(after.stationDocument)) as unknown,
      ).toEqual(after.stationDocument);
      // The restored version is the one a differential update is checked against.
      expect(after.localAuthListManager.applyDifferential(8, [], LIMITS)).toBe(
        "VersionMismatch",
      );
      expect(after.localAuthListManager.applyDifferential(9, [], LIMITS)).toBe(
        "Accepted",
      );
    } finally {
      db.close();
    }
  });

  it("keeps all-digit identifiers in the order they were sent, stored and restored", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const before = chargePointOn(db);
      const items = ["TAG", "200", "100"].map((idTag) => ({
        idTag,
        idTagInfo: { status: "Accepted" as const },
      }));
      expect(before.localAuthListManager.applyFull(1, items, LIMITS)).toBe(
        "Accepted",
      );
      const keys = Object.keys(
        before.stationDocument.localAuthList?.entries ?? {},
      );
      expect(keys).toEqual(["~tag", "~200", "~100"]);
      before.dispose();
      expect(
        Object.keys(
          JSON.parse(rowOf(db)?.entries as string) as Record<string, unknown>,
        ),
      ).toEqual(keys);

      const after = chargePointOn(db);
      expect(
        Object.keys(after.stationDocument.localAuthList?.entries ?? {}),
      ).toEqual(keys);
      expect(after.localAuthListManager.getEntry("100")?.status).toBe(
        "Accepted",
      );
    } finally {
      db.close();
    }
  });

  it("keeps the version of an empty list, and lets go of a list that is empty at version 0", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const first = chargePointOn(db);
      first.localAuthListManager.applyFull(9, [], LIMITS);
      expect(first.stationDocument.localAuthList).toEqual({
        version: 9,
        entries: {},
      });
      first.dispose();

      const second = chargePointOn(db);
      expect(second.localAuthListManager.getVersion()).toBe(9);
      second.localAuthListManager.applyFull(0, [], LIMITS);
      expect(second.stationDocument.localAuthList).toBeUndefined();
      expect(rowOf(db)).toBeNull();
      second.dispose();

      expect(chargePointOn(db).localAuthListManager.getVersion()).toBe(0);
    } finally {
      db.close();
    }
  });

  it("is not stored when the update is refused, and not lost when the station is disposed", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const cp = chargePointOn(db);
      cp.localAuthListManager.applyFull(
        2,
        [{ idTag: "A", idTagInfo: { status: "Accepted" } }],
        LIMITS,
      );
      expect(cp.localAuthListManager.applyDifferential(2, [], LIMITS)).toBe(
        "VersionMismatch",
      );
      expect(rowOf(db)?.version).toBe(2);
      cp.dispose();
      expect(rowOf(db)?.version).toBe(2);
      expect(cp.stationDocument.localAuthList).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("is a station's own: another station on the database does not see it", () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      chargePointOn(db, "CP-A").localAuthListManager.applyFull(5, [], LIMITS);
      expect(chargePointOn(db, "CP-B").localAuthListManager.getVersion()).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });
});
