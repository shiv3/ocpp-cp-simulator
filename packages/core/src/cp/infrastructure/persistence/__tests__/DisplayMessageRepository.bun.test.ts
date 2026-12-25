// Runs under `bun test` because it uses the `bun:sqlite` built-in.
import { describe, expect, it } from "bun:test";

import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { makeChargePoint } from "../../../domain/charge-point/__tests__/chargePointFixtures";
import { noDatabaseRepositories } from "../../../domain/persistence/noDatabaseRepositories";
import { RepositoryStationStore } from "../../../domain/persistence/RepositoryStationStore";
import { restoreSnapshot } from "../../../domain/persistence/restoreSnapshot";
import { Logger } from "../../../shared/Logger";
import {
  handleGetDisplayMessagesV201,
  handleSetDisplayMessageV201,
} from "../../transport/v201/displayMessagesV201";
import { BunSqliteDatabase } from "../BunSqliteDatabase";
import { SqliteDisplayMessageRepository } from "../SqliteDisplayMessageRepository";

/** The station has a display (`chargerCapabilities.displayMessages`). */
const WITH_DISPLAY = { connectors: [], displayMessages: {} };

const ctx = (chargePoint: ChargePoint) => ({
  chargePoint,
  logger: new Logger(),
  sendCall: () => undefined,
});

const info = (id: number, rest: Record<string, unknown> = {}) => ({
  id,
  priority: "NormalCycle",
  message: { format: "UTF8", content: `message ${id}` },
  ...rest,
});

/** O01.FR.10 / O02.FR.10: display messages survive a power cycle. */
describe.each(["OCPP-2.0.1", "OCPP-2.1"])(
  "%s display messages after a restart",
  (ocppVersion) => {
    it("keeps set and replaced messages, forgets cleared and expired ones (O01.FR.10)", () => {
      const db = BunSqliteDatabase.open(":memory:");
      const id = `CP-DISPLAY-RESTART-${ocppVersion}`;
      const first = makeChargePoint({
        id,
        ocppVersion,
        database: db,
        chargerCapabilities: WITH_DISPLAY,
      });
      first.displayMessages.set(info(1));
      first.displayMessages.set(info(2));
      first.displayMessages.set(info(1, { priority: "InFront" }));
      first.displayMessages.clear(2);
      first.displayMessages.set(
        info(3, { endDateTime: new Date(Date.now() + 1000).toISOString() }),
      );
      first.dispose();

      // The third message's end time passes while the station is off.
      db.run(
        "UPDATE display_messages SET message = ? WHERE cp_id = ? AND message_id = 3",
        [
          JSON.stringify(
            info(3, { endDateTime: new Date(Date.now() - 1).toISOString() }),
          ),
          id,
        ],
      );

      const second = makeChargePoint({
        id,
        ocppVersion,
        database: db,
        chargerCapabilities: WITH_DISPLAY,
      });
      try {
        expect(second.displayMessages.list()).toEqual([
          info(1, { priority: "InFront" }),
        ]);
        // The expired row is gone from the table too.
        expect(
          new SqliteDisplayMessageRepository(id, db).load().map((m) => m.id),
        ).toEqual([1]);
      } finally {
        second.dispose();
      }
    });

    it("drops a restored message whose transaction did not come back before answering (O02.FR.02)", () => {
      const db = BunSqliteDatabase.open(":memory:");
      const id = `CP-DISPLAY-TX-${ocppVersion}`;
      new SqliteDisplayMessageRepository(id, db).save(
        info(5, { transactionId: "tx-gone" }),
      );
      const cp = makeChargePoint({
        id,
        ocppVersion,
        database: db,
        chargerCapabilities: WITH_DISPLAY,
      });
      try {
        const get = handleGetDisplayMessagesV201({ requestId: 1 }, ctx(cp));
        expect(get.response).toEqual({ status: "Unknown" });
        expect(new SqliteDisplayMessageRepository(id, db).load()).toEqual([]);
        expect(
          handleSetDisplayMessageV201({ message: info(6) }, ctx(cp)).response,
        ).toEqual({ status: "Accepted" });
      } finally {
        cp.dispose();
      }
    });
  },
);

describe("display messages in a snapshot", () => {
  it("are in the station document, restore into another database, and leave no timer behind", () => {
    const first = makeChargePoint({
      id: "cp-snap",
      ocppVersion: "OCPP-2.0.1",
      database: BunSqliteDatabase.open(":memory:"),
      chargerCapabilities: WITH_DISPLAY,
    });
    const end = new Date(Date.now() + 60_000).toISOString();
    first.displayMessages.set(info(1, { endDateTime: end }));
    const snapshot = first.snapshot();
    expect(snapshot.station.displayMessages).toEqual([
      info(1, { endDateTime: end }),
    ]);
    expect(snapshot.station.timers).toBeDefined();
    first.dispose();
    expect(first.stationDocument.timers).toBeUndefined();

    const db = BunSqliteDatabase.open(":memory:");
    const repository = new SqliteDisplayMessageRepository("cp-snap", db);
    repository.save(info(9));
    const store = new RepositoryStationStore(
      { ...noDatabaseRepositories(), displayMessages: repository },
      "cp-snap",
    );
    restoreSnapshot(store, snapshot, "OCPP-2.0.1");
    expect(repository.load()).toEqual([info(1, { endDateTime: end })]);
  });
});

describe("SqliteDisplayMessageRepository", () => {
  it("skips an unreadable row", () => {
    const db = BunSqliteDatabase.open(":memory:");
    db.run(
      "INSERT INTO display_messages (cp_id, message_id, message) VALUES ('cp', 1, 'not json'), ('cp', 2, '{}')",
    );
    const repository = new SqliteDisplayMessageRepository("cp", db);
    repository.save(info(3));
    expect(repository.load()).toEqual([info(3)]);
  });

  it("stores nothing for a 1.6 station", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const cp = makeChargePoint({ id: "cp-16", database: db });
    try {
      cp.displayMessages.set(info(1));
      const stored = new SqliteDisplayMessageRepository("cp-16", db).load();
      expect(stored).toEqual([]);
    } finally {
      cp.dispose();
    }
  });
});
