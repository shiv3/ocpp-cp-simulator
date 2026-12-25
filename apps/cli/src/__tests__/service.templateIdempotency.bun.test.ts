import { describe, expect, it } from "bun:test";

import { CLIChargePointService } from "../service";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { SqliteScenarioRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/SqliteScenarioRepository";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import { testCpInit } from "./testCpInit";

/**
 * Template instances used to get a `${templateId}-${cpId}-c${connectorId}-
 * ${Date.now()}-${suffix}` id, were persisted, and were all rehydrated on the
 * next boot. So every pod restart and every template re-run added one more copy
 * per connector: the field report found three Essential CP Behavior entries
 * with weeks-old timestamps sitting in `list_scenarios`, and nothing ever
 * cleaned them up.
 *
 * Instantiating a template on a connector replaces any earlier instance of
 * THAT template on THAT connector — a different template on the same connector
 * is untouched, and so is the same template on another connector. Since #338
 * that is a property of the id, `<templateId>-c<connector>`, rather than of a
 * per-template cleanup pass (deleted): the daemon has one
 * prune, for startup-generated rows only.
 */
const TEMPLATE = "essential-cp-behavior";
const OTHER_TEMPLATE = "full-charging-cycle";
const CP_ID = "cp-template-idempotency";

function newService(database?: Database): CLIChargePointService {
  return new CLIChargePointService(
    testCpInit({
      cpId: CP_ID,
      connectors: 2,
    }),
    database ?? BunSqliteDatabase.open(":memory:"),
  );
}

function idsOn(service: CLIChargePointService, connectorId: number): string[] {
  return service.listScenarios(connectorId).map((s) => s.scenarioId);
}

describe("template instantiation is idempotent per (template, connector)", () => {
  it("replaces the previous instance under a stable id instead of accumulating", () => {
    const service = newService();

    const first = service.loadScenarioTemplate(TEMPLATE, 1);
    expect(first).toBe(`${TEMPLATE}-c1`);
    expect(idsOn(service, 1)).toEqual([first]);

    const second = service.loadScenarioTemplate(TEMPLATE, 1);
    const third = service.loadScenarioTemplate(TEMPLATE, 1);

    // Still exactly one, under the same key every time.
    expect(idsOn(service, 1)).toEqual([third]);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it("replaces the definition, not just the key", () => {
    const service = newService();
    service.loadScenarioTemplate(TEMPLATE, 1, undefined, { enabled: false });
    const id = service.loadScenarioTemplate(TEMPLATE, 1);
    expect(service.getScenario(1, id)?.enabled).not.toBe(false);
  });

  it("leaves a different template on the same connector alone", () => {
    const service = newService();
    const other = service.loadScenarioTemplate(OTHER_TEMPLATE, 1);
    service.loadScenarioTemplate(TEMPLATE, 1);
    const second = service.loadScenarioTemplate(TEMPLATE, 1);

    expect(idsOn(service, 1).sort()).toEqual([other, second].sort());
  });

  it("leaves the same template on another connector alone", () => {
    const service = newService();
    const onC1 = service.loadScenarioTemplate(TEMPLATE, 1);
    const onC2 = service.loadScenarioTemplate(TEMPLATE, 2);
    service.loadScenarioTemplate(TEMPLATE, 1);

    expect(onC2).not.toBe(onC1);
    expect(idsOn(service, 2)).toEqual([onC2]);
    expect(idsOn(service, 1)).toEqual([onC1]);
  });

  it("stamps templateId on the instance", () => {
    const service = newService();
    const id = service.loadScenarioTemplate(TEMPLATE, 1);
    expect(service.getScenario(1, id)?.templateId).toBe(TEMPLATE);
  });

  it("seedDefaultScenarios stays a single entry per connector across reseeds", () => {
    const service = newService();
    service.seedDefaultScenarios(TEMPLATE);
    service.seedDefaultScenarios(TEMPLATE);
    service.seedDefaultScenarios(TEMPLATE);

    expect(idsOn(service, 1)).toHaveLength(1);
    expect(idsOn(service, 2)).toHaveLength(1);
  });

  it("keeps a single row in the database, not just in memory", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const service = newService(db);
    service.loadScenarioTemplate(TEMPLATE, 1);
    const kept = service.loadScenarioTemplate(TEMPLATE, 1);

    // A fresh service over the same DB is exactly the restart path.
    const restarted = newService(db);
    expect(restarted.restoreScenariosFromDatabase()).toBe(1);
    expect(idsOn(restarted, 1)).toEqual([kept]);
  });

  it("a stored scenario with a node type this runtime does not know is reported and not loaded; the restart goes on", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const service = newService(db);
    const kept = service.loadScenarioTemplate(TEMPLATE, 1);
    // What an older build, or a hand edit, left in the state database.
    const stored = { ...service.getScenario(1, kept)! };
    stored.id = "from-an-older-build";
    stored.nodes = [
      ...stored.nodes,
      { id: "odd-1", type: "ocppcall", label: "typo" } as never,
    ];
    new SqliteScenarioRepository(db).save(CP_ID, 1, stored);

    const restarted = newService(db);
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let restored: number;
    try {
      restored = restarted.restoreScenariosFromDatabase();
    } finally {
      process.stderr.write = realWrite;
    }
    expect(restored).toBe(1);
    expect(idsOn(restarted, 1)).toEqual([kept]);
    expect(written.join("")).toContain("from-an-older-build");
    expect(written.join("")).toContain('unknown type "ocppcall"');
    // Not deleted: the row stays for the operator to fix.
    expect(
      new SqliteScenarioRepository(db).listByConnector(CP_ID, 1),
    ).toHaveLength(2);
  });

  it("replaces the instances older builds minted for this template on this connector when loading it at runtime", () => {
    // An older build's clock-suffixed instance of the same template on the
    // same connector is what this load replaces, as the builds that minted it
    // removed it; left in place it would run beside the stable instance. The
    // match is the exact legacy id shape (see legacyStartupInstances.ts), not
    // `templateId`: an instance under another id is the operator's and stays.
    const db = BunSqliteDatabase.open(":memory:");
    const service = newService(db);
    const template = service.getScenario(
      1,
      service.loadScenarioTemplate(TEMPLATE, 1),
    )!;
    const legacy = [
      {
        ...template,
        id: `${TEMPLATE}-${CP_ID}-c1-1750000000000-abc123`,
        templateId: undefined,
      },
      { ...template, id: `${TEMPLATE}-${CP_ID}-c1-1760000000000-def456` },
    ];
    for (const definition of legacy) service.loadScenario(1, definition);
    const operators = { ...template, id: "operators-copy" };
    service.loadScenario(1, operators);

    const fresh = service.loadScenarioTemplate(TEMPLATE, 1);

    expect(idsOn(service, 1).sort()).toEqual([fresh, operators.id].sort());
  });

  it("does not mistake a different template whose id shares this one's prefix", () => {
    const service = newService();
    // `essential-cp-behavior-extended` starts with the template id under test;
    // a bare prefix match would wrongly delete it.
    const lookalike = `${TEMPLATE}-extended-c1`;
    const template = service.loadScenarioTemplate(TEMPLATE, 1);
    service.loadScenario(1, {
      ...service.getScenario(1, template)!,
      id: lookalike,
      templateId: `${TEMPLATE}-extended`,
    });

    service.loadScenarioTemplate(TEMPLATE, 1);

    expect(idsOn(service, 1)).toContain(lookalike);
    expect(idsOn(service, 1)).toHaveLength(2);
  });
});
