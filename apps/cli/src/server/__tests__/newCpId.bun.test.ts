import { afterEach, describe, expect, it } from "bun:test";

import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { identityTaken } from "../registry/identityRename";
import { classifyFacadeError } from "../rpc/facadeErrors";

/**
 * A new charge point cannot take an id longer than the event envelope's
 * `cpId` (256), nor a socket.io room name the event stream reserves.
 */

const RESERVED_CP_IDS = [
  "*",
  "registry",
  "config",
  "scenario-definitions",
  "file-reload",
  "__library__",
];

const registries: CPRegistry[] = [];
afterEach(() => {
  while (registries.length > 0) registries.pop()?.shutdownAll();
});

const INIT = {
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "V",
  model: "M",
  basicAuth: null,
} as const;

function registry(): CPRegistry {
  const r = new CPRegistry(new EventBus(), null);
  registries.push(r);
  return r;
}

describe("ids a new charge point cannot take", () => {
  it("refuses an id over 256 characters, accepts one of 256", () => {
    const r = registry();
    expect(() =>
      r.create({ cpId: "x".repeat(257), ...INIT }, { seedDefault: false }),
    ).toThrow("longer than 256");
    expect(r.list()).toEqual([]);
    r.create({ cpId: "x".repeat(256), ...INIT }, { seedDefault: false });
    expect(r.list()).toEqual(["x".repeat(256)]);
  });

  it("refuses every reserved room name", () => {
    const r = registry();
    for (const cpId of RESERVED_CP_IDS) {
      expect(() => r.create({ cpId, ...INIT }, { seedDefault: false })).toThrow(
        "reserved",
      );
    }
    expect(r.list()).toEqual([]);
  });

  it("answers the refusal as invalid_params with the reason", () => {
    const r = registry();
    let error: unknown;
    try {
      r.create({ cpId: "registry", ...INIT }, { seedDefault: false });
    } catch (err) {
      error = err;
    }
    const failure = classifyFacadeError(error);
    expect(failure?.code).toBe("invalid_params");
    expect(failure?.message).toContain("reserved");
  });

  it("a rename cannot take a reserved name either", () => {
    const r = registry();
    const ctx = (
      r as unknown as {
        identityRenameContext(): Parameters<typeof identityTaken>[0];
      }
    ).identityRenameContext();
    expect(identityTaken(ctx, "registry")).toBe(true);
    expect(identityTaken(ctx, "free-id")).toBe(false);
  });

  it("a station already stored under a refused id still loads at start", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const first = new CPRegistry(new EventBus(), db);
    registries.push(first);
    first.create({ cpId: "TMP-ID", ...INIT }, { seedDefault: false });
    first.shutdownAll();
    // What an older daemon could have stored.
    for (const table of ["charge_points", "connector_runtime"]) {
      try {
        db.run(`UPDATE ${table} SET cp_id = ? WHERE cp_id = ?`, [
          "registry",
          "TMP-ID",
        ]);
      } catch {
        // table absent in this schema version
      }
    }
    const restarted = new CPRegistry(new EventBus(), db);
    registries.push(restarted);
    expect(restarted.restoreFromDatabase({ connect: false })).toEqual([
      "registry",
    ]);
  });
});
