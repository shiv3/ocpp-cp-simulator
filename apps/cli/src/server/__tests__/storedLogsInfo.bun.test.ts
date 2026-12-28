import { afterEach, describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { runMigrations } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import {
  DEFAULT_LOG_MAX_ROWS_PER_CP,
  setDefaultLogMaxRowsPerCp,
} from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/LogRepository";
import { setLogLimits } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import type { StoredLogsInfo } from "@ocpp-cp-simulator/contracts/index";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";

let registry: CPRegistry;

function daemon(
  withDatabase: boolean,
  database = withDatabase ? BunSqliteDatabase.open(":memory:") : null,
) {
  if (database) runMigrations(database);
  const bus = new EventBus();
  registry = new CPRegistry(bus, database, {} as never);
  const deps = createRuntimeDeps({ registry, bus, database });
  const { logger } = registry.create(
    {
      cpId: "cp-1",
      wsUrl: "ws://127.0.0.1:9/never",
      connectors: 1,
      vendor: "v",
      model: "m",
      basicAuth: null,
    },
    { seedDefault: false },
  ).chargePoint;
  const params = { cpId: "cp-1" };
  return {
    database,
    write: (from: number, to: number) => {
      for (let i = from; i <= to; i++) logger.info(`line ${i}`);
    },
    clear: () => runRpc(deps, { method: "logs.clear", params }),
    info: () =>
      runRpc(deps, { method: "logs.info", params }) as Promise<StoredLogsInfo>,
    lines: async () =>
      (
        (await runRpc(deps, { method: "logs.get", params })) as {
          message: string;
        }[]
      ).map((l) => l.message),
  };
}

afterEach(() => {
  for (const id of registry.list()) registry.remove(id, { notify: false });
  setLogLimits({ perStation: 0, total: 0 });
  setDefaultLogMaxRowsPerCp(DEFAULT_LOG_MAX_ROWS_PER_CP);
});

describe("logs.info", () => {
  it("counts what the limit removed, and tells the time of the first line kept", async () => {
    setLogLimits({ perStation: 5, total: 0 });
    const d = daemon(false);
    await d.clear();
    d.write(1, 12);
    expect(await d.lines()).toEqual([8, 9, 10, 11, 12].map((i) => `line ${i}`));
    const info = await d.info();
    expect(info).toMatchObject({ kept: 5, dropped: 7 });
    expect(Date.parse(info.oldestTimestamp!)).toBeGreaterThan(0);
  });

  it("counts the rows the retention of the database removed, over a restart too", async () => {
    setDefaultLogMaxRowsPerCp(100);
    const d = daemon(true);
    await d.clear();
    d.write(1, 1000);
    expect(await d.lines()).toHaveLength(100);
    expect(await d.info()).toMatchObject({ kept: 100, dropped: 900 });

    registry.shutdownAll();
    const again = daemon(true, d.database);
    const kept = (await again.lines()).length;
    expect(await again.info()).toMatchObject({ kept, dropped: 900 });

    await again.clear();
    again.write(1, 1);
    expect(await again.info()).toMatchObject({ dropped: 0, cleared: true });
  });

  it("still knows after a restart that the rows were cleared", async () => {
    const d = daemon(true);
    d.write(1, 3);
    await d.clear();
    registry.shutdownAll();
    const again = daemon(true, d.database);
    again.write(4, 5);
    expect(await again.info()).toMatchObject({ dropped: 0, cleared: true });
  });

  it("starts again for a charge point that was removed", async () => {
    const d = daemon(true);
    d.write(1, 3);
    await d.clear();
    registry.remove("cp-1", { notify: false });
    const again = daemon(true, d.database);
    again.write(4, 5);
    expect(await again.info()).toMatchObject({ dropped: 0, cleared: false });
  });
});

describe.each([
  ["in memory", false],
  ["in the database", true],
])("logs.clear, lines %s", (_, withDatabase) => {
  it("clears every line written before it, and keeps every later one", async () => {
    const d = daemon(withDatabase);
    d.write(1, 70);
    // The last ones still wait to be stored.
    await d.clear();
    expect(await d.lines()).toEqual([]);
    expect(await d.info()).toEqual({
      kept: 0,
      dropped: 0,
      cleared: true,
      oldestTimestamp: null,
    });
    d.write(71, 72);
    expect(await d.lines()).toEqual(["line 71", "line 72"]);
    expect(await d.info()).toMatchObject({ kept: 2, cleared: true });
  });
});
