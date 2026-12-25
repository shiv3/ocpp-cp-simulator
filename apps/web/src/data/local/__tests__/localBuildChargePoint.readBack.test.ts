// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const idb = vi.hoisted(() => ({ data: new Map<string, Uint8Array>() }));
vi.mock("idb-keyval", () => ({
  createStore: () => "fake-store",
  get: async (key: string) => idb.data.get(key),
  set: async (key: string, value: Uint8Array) => {
    idb.data.set(key, value);
  },
}));
vi.mock("sql.js/dist/sql-wasm.wasm?url", () => ({
  default: createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"),
}));

import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { DefaultBootNotification } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { LocalChargePointService } from "../LocalChargePointService";
import { SqlJsDatabase } from "../../sqlite/SqlJsDatabase";
import { attachConnectorPersistence } from "../localConnectorPersistence";
import {
  buildChargePoint as buildOnly,
  type LocalChargePointDefinition,
} from "../localBuildChargePoint";

/** As the service does it: build with read-back, then keep it stored. */
function buildChargePoint(
  database: SqlJsDatabase | null,
  definition: LocalChargePointDefinition,
): ChargePoint {
  const cp = buildOnly(database, definition);
  if (database) attachConnectorPersistence(cp);
  return cp;
}

const DEFINITION: LocalChargePointDefinition = {
  id: "CP-RB",
  connectorNumber: 2,
  bootNotification: DefaultBootNotification,
  wsUrl: "ws://localhost:9000/ocpp/",
  basicAuth: null,
  autoMeterValueSetting: null,
  ocppVersion: "OCPP-1.6J",
};

function runtimeRows(database: SqlJsDatabase): number {
  return database.all("SELECT 1 FROM connector_runtime WHERE cp_id = ?", [
    DEFINITION.id,
  ]).length;
}

describe("buildChargePoint read-back (page reload)", () => {
  let built: ChargePoint[] = [];
  beforeEach(() => {
    idb.data.clear();
    built = [];
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const cp of built) cp.dispose();
    vi.restoreAllMocks();
  });

  it("brings a running transaction back after a reload", async () => {
    const database = await SqlJsDatabase.create();
    const first = buildChargePoint(database, DEFINITION);
    first.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await first.startTransaction("TAG-RB", 1);
    const started = first.getConnector(1)?.transaction;
    expect(started).toBeTruthy();
    first.dispose();

    const reloaded = buildChargePoint(database, DEFINITION);
    built.push(reloaded);
    const restored = reloaded.getConnector(1)?.transaction;
    expect(restored?.sessionId).toBe(started?.sessionId);
    expect(restored?.startTime.getTime()).toBe(started?.startTime.getTime());
    expect(reloaded.getConnector(2)?.transaction ?? null).toBeNull();
  });

  it("drops rows that were never read back by this build, once", async () => {
    // Rows with no fingerprint (an earlier build, or a removed station of the
    // same id) are not trusted.
    const database = await SqlJsDatabase.create();
    const first = buildChargePoint(database, DEFINITION);
    first.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await first.startTransaction("TAG-RB", 1);
    first.dispose();
    database.run("DELETE FROM kv WHERE key = ?", [
      `localstation:${DEFINITION.id}`,
    ]);

    const reloaded = buildChargePoint(database, DEFINITION);
    built.push(reloaded);
    expect(reloaded.getConnector(1)?.transaction ?? null).toBeNull();
  });

  it("starts fresh and clears the rows when the definition changed", async () => {
    const database = await SqlJsDatabase.create();
    const first = buildChargePoint(database, DEFINITION);
    first.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await first.startTransaction("TAG-RB", 1);
    first.dispose();

    const changed = buildChargePoint(database, {
      ...DEFINITION,
      connectorNumber: 3,
    });
    built.push(changed);
    expect(changed.getConnector(1)?.transaction ?? null).toBeNull();
    expect(runtimeRows(database)).toBe(0);
  });

  it("starts fresh when the CSMS address changed, keeps state for the same address written differently", async () => {
    const database = await SqlJsDatabase.create();
    const first = buildChargePoint(database, DEFINITION);
    first.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await first.startTransaction("TAG-RB", 1);
    first.dispose();

    const same = buildChargePoint(database, {
      ...DEFINITION,
      wsUrl: "WS://LOCALHOST:9000/ocpp/",
    });
    built.push(same);
    expect(same.getConnector(1)?.transaction).toBeTruthy();
    same.dispose();

    const other = buildChargePoint(database, {
      ...DEFINITION,
      wsUrl: "ws://other-csms.example:9000/ocpp/",
    });
    built.push(other);
    expect(other.getConnector(1)?.transaction ?? null).toBeNull();
    expect(runtimeRows(database)).toBe(0);
  });

  it("is not blocked by a damaged stored row", async () => {
    const database = await SqlJsDatabase.create();
    const first = buildChargePoint(database, DEFINITION);
    first.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await first.startTransaction("TAG-RB", 1);
    first.dispose();
    database.run(
      "UPDATE connector_runtime SET transaction_json = ? WHERE cp_id = ?",
      ["{not json", DEFINITION.id],
    );

    const cp = buildChargePoint(database, DEFINITION);
    built.push(cp);
    expect(cp.getConnector(1)).toBeDefined();
    expect(cp.getConnector(1)?.transaction ?? null).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  for (const version of ["OCPP-2.0.1", "OCPP-2.1", "OCPP-1.6J"]) {
    it(`${version}: a station v0.10.1 left Inoperative stays so; its connectors get their own state on 2.x only`, async () => {
      const { default: initSqlJs } = await import("sql.js");
      const SQL = await initSqlJs();
      const old = new SQL.Database();
      old.exec(
        readFileSync(
          "packages/core/src/cp/infrastructure/persistence/__tests__/fixtures/schema-v0.10.1.sql",
          "utf8",
        ),
      );
      for (const connectorId of [0, 1, 2]) {
        old.run(
          "INSERT INTO connector_settings (cp_id, connector_id, availability) VALUES (?, ?, 'Inoperative')",
          [DEFINITION.id, connectorId],
        );
      }
      idb.data.set("main", old.export());
      old.close();

      const own = version === "OCPP-1.6J" ? "Inoperative" : "Operative";
      for (let load = 0; load < 2; load++) {
        const database = await SqlJsDatabase.create();
        const cp = buildChargePoint(database, {
          ...DEFINITION,
          ocppVersion: version,
        });
        built.push(cp);
        expect(cp.getConnector(1)?.availability).toBe("Inoperative");
        expect(cp.getConnector(2)?.availability).toBe("Inoperative");
        expect(
          database
            .all<{
              availability: string;
            }>(
              "SELECT availability FROM connector_settings WHERE cp_id = ? ORDER BY connector_id",
              [DEFINITION.id],
            )
            .map((row) => row.availability),
        ).toEqual(["Inoperative", own, own]);
        await database.flush();
      }
    });
  }

  it("keeps the memory-only behaviour without a database", () => {
    const cp = buildChargePoint(null, DEFINITION);
    built.push(cp);
    expect(cp.getConnector(1)?.transaction ?? null).toBeNull();
  });

  it("a URL edited in a running page does not rebuild the station; the next page starts fresh", async () => {
    const database = await SqlJsDatabase.create();
    const service = new LocalChargePointService(database);
    await service.syncLocalChargePoints([DEFINITION]);
    const cp = service.getLocalChargePoint(DEFINITION.id) as ChargePoint;
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await cp.startTransaction("TAG-RB", 1);

    const edited = { ...DEFINITION, wsUrl: "ws://other-csms.example:9000/" };
    await service.syncLocalChargePoints([edited]);
    // Today and still: the running station object is kept as it is.
    expect(service.getLocalChargePoint(DEFINITION.id)).toBe(cp);
    expect(cp.getConnector(1)?.transaction).toBeTruthy();
    await service.syncLocalChargePoints([]);

    const reloaded = new LocalChargePointService(database);
    await reloaded.syncLocalChargePoints([edited]);
    const next = reloaded.getLocalChargePoint(DEFINITION.id) as ChargePoint;
    expect(next.getConnector(1)?.transaction ?? null).toBeNull();
    await reloaded.syncLocalChargePoints([]);
  });
});
