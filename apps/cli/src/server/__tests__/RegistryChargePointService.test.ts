import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ScenarioNodeType,
  type ScenarioDefinition,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { EVSettings } from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import type {
  Database,
  SqlParam,
  SqlRow,
} from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import { SqliteScenarioRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/SqliteScenarioRepository";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type { SimulatorConfigInput } from "@ocpp-cp-simulator/contracts/index";
import { SqliteConnectorSettingsRepository } from "@ocpp-cp-simulator/client/sqlite/SqliteConnectorSettingsRepository";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import type { RegistryConfigRepository } from "../RegistryChargePointService";
import { RegistryChargePointService } from "../RegistryChargePointService";

interface ScenarioRow {
  cp_id: string;
  connector_id: number;
  scenario_id: string;
  name: string;
  enabled: number;
  updated_at: string;
  definition: string;
}

interface LogRow {
  id: number;
  cp_id: string;
  timestamp: string;
  level: string;
  log_type: string;
  message: string;
}

class MemoryFacadeDatabase implements Database {
  private readonly kv = new Map<string, string>();
  private readonly scenarios = new Map<string, ScenarioRow>();
  private readonly autoMeter = new Map<string, string | null>();
  private readonly logs: LogRow[] = [];
  private nextLogId = 1;

  exec(sql: string): void {
    // Transactions (and the savepoints of `withTransaction`) are no-ops here.
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/.test(sql.trim())) return;
    throw new Error(`Unexpected exec: ${sql}`);
  }

  run(sql: string, params: SqlParam[] = []): void {
    const normalized = compactSql(sql);

    if (normalized.startsWith("INSERT INTO kv (key, value)")) {
      const [key, value] = params;
      this.kv.set(String(key), String(value));
      return;
    }

    if (normalized === "DELETE FROM kv WHERE key = ?") {
      this.kv.delete(String(params[0]));
      return;
    }

    if (normalized.startsWith("INSERT INTO scenarios ")) {
      const [
        cpId,
        connectorId,
        scenarioId,
        name,
        enabled,
        updatedAt,
        definition,
      ] = params;
      const row: ScenarioRow = {
        cp_id: String(cpId),
        connector_id: Number(connectorId),
        scenario_id: String(scenarioId),
        name: String(name),
        enabled: Number(enabled),
        updated_at: String(updatedAt),
        definition: String(definition),
      };
      this.scenarios.set(
        this.scenarioKey(row.cp_id, row.connector_id, row.scenario_id),
        row,
      );
      return;
    }

    if (
      normalized ===
      "DELETE FROM scenarios WHERE cp_id = ? AND connector_id = ? AND scenario_id = ?"
    ) {
      const [cpId, connectorId, scenarioId] = params;
      this.scenarios.delete(
        this.scenarioKey(String(cpId), Number(connectorId), String(scenarioId)),
      );
      return;
    }

    if (
      normalized ===
      "DELETE FROM scenarios WHERE cp_id = ? AND connector_id = ?"
    ) {
      const [cpId, connectorId] = params;
      for (const row of [...this.scenarios.values()]) {
        if (
          row.cp_id === String(cpId) &&
          row.connector_id === Number(connectorId)
        ) {
          this.scenarios.delete(
            this.scenarioKey(row.cp_id, row.connector_id, row.scenario_id),
          );
        }
      }
      return;
    }

    if (
      normalized.startsWith(
        "INSERT INTO connector_settings (cp_id, connector_id, auto_meter)",
      )
    ) {
      const [cpId, connectorId, value] = params;
      this.autoMeter.set(
        this.connectorKey(String(cpId), Number(connectorId)),
        value === null ? null : String(value),
      );
      return;
    }

    // What a clear leaves behind: storedLogsInfo.bun.test.ts, on a database.
    if (normalized.startsWith("INSERT INTO log_gaps")) return;

    if (normalized === "DELETE FROM logs WHERE cp_id = ?") {
      const cpId = String(params[0]);
      for (let index = this.logs.length - 1; index >= 0; index -= 1) {
        if (this.logs[index].cp_id === cpId) this.logs.splice(index, 1);
      }
      return;
    }

    const resetTable = /^DELETE FROM ([a-z_]+)$/.exec(normalized);
    if (resetTable) {
      this.clearTable(resetTable[1]);
      return;
    }

    throw new Error(`Unexpected run: ${sql}`);
  }

  all<T = SqlRow>(sql: string, params: SqlParam[] = []): T[] {
    const normalized = compactSql(sql);

    if (
      normalized.startsWith(
        "SELECT definition FROM scenarios WHERE cp_id = ? AND connector_id = ?",
      )
    ) {
      const [cpId, connectorId] = params;
      return [...this.scenarios.values()]
        .filter(
          (row) =>
            row.cp_id === String(cpId) &&
            row.connector_id === Number(connectorId),
        )
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .map((row) => ({ definition: row.definition }) as T);
    }

    if (
      normalized ===
      "SELECT timestamp, level, log_type, message FROM logs WHERE cp_id = ? ORDER BY id ASC"
    ) {
      const cpId = String(params[0]);
      return this.logs
        .filter((row) => row.cp_id === cpId)
        .sort((a, b) => a.id - b.id)
        .map(
          (row) =>
            ({
              timestamp: row.timestamp,
              level: row.level,
              log_type: row.log_type,
              message: row.message,
            }) as T,
        );
    }

    throw new Error(`Unexpected all: ${sql}`);
  }

  get<T = SqlRow>(sql: string, params: SqlParam[] = []): T | null {
    const normalized = compactSql(sql);

    if (normalized === "SELECT value FROM kv WHERE key = ?") {
      const value = this.kv.get(String(params[0]));
      return value === undefined ? null : ({ value } as T);
    }

    if (
      normalized ===
      "SELECT auto_meter FROM connector_settings WHERE cp_id = ? AND connector_id = ?"
    ) {
      const [cpId, connectorId] = params;
      const value = this.autoMeter.get(
        this.connectorKey(String(cpId), Number(connectorId)),
      );
      return value === undefined ? null : ({ auto_meter: value } as T);
    }

    return this.all<T>(sql, params)[0] ?? null;
  }

  close(): void {}

  async flush(): Promise<void> {}

  addLog(cpId: string, message: string): void {
    this.logs.push({
      id: this.nextLogId,
      cp_id: cpId,
      timestamp: `2026-06-30T00:00:0${this.nextLogId}.000Z`,
      level: "INFO",
      log_type: "General",
      message,
    });
    this.nextLogId += 1;
  }

  private clearTable(table: string): void {
    switch (table) {
      case "kv":
        this.kv.clear();
        break;
      case "scenarios":
        this.scenarios.clear();
        break;
      case "connector_settings":
        this.autoMeter.clear();
        break;
      case "logs":
        this.logs.splice(0, this.logs.length);
        break;
      default:
        break;
    }
  }

  private connectorKey(cpId: string, connectorId: number): string {
    return `${cpId}\0${connectorId}`;
  }

  private scenarioKey(
    cpId: string,
    connectorId: number,
    scenarioId: string,
  ): string {
    return `${cpId}\0${connectorId}\0${scenarioId}`;
  }
}

class MemoryConfigRepository implements RegistryConfigRepository {
  private value: SimulatorConfigInput | null = null;
  private readonly listeners = new Set<
    (config: SimulatorConfigInput | null) => void
  >();

  async load(): Promise<SimulatorConfigInput | null> {
    return this.value;
  }

  async save(config: SimulatorConfigInput | null): Promise<void> {
    this.value = config;
    this.listeners.forEach((listener) => listener(config));
  }

  subscribe(
    handler: (config: SimulatorConfigInput | null) => void,
  ): () => void {
    this.listeners.add(handler);
    void this.load().then(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
}

const registries: CPRegistry[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (registries.length > 0) {
    registries.pop()?.shutdownAll();
  }
});

describe("RegistryChargePointService", () => {
  it("an update that clears an explicit SOAP callback URL switches the charge point to derivation (#183)", async () => {
    const { service } = createFacade({
      soapPublicBaseUrl: "https://a1b2.ngrok-free.app",
      soapPath: "/ocpp/soap",
    });
    const soap = {
      cpId: "cp-soap",
      wsUrl: "http://csms.test/steve/services/CentralSystemService",
      ocppVersion: "OCPP-1.6S" as const,
      connectors: 1,
      vendor: "V",
      model: "M",
    };
    await service.createChargePoint({
      ...soap,
      soapCallbackUrl:
        "https://explicit.test/ocpp/soap/cp-soap/ChargePointService",
    });

    // The form sends an empty field as "no URL": that is a request to derive,
    // not a request to keep the URL it just erased.
    await service.updateChargePoint(soap);

    await expect(service.getChargePoint("cp-soap")).resolves.toEqual(
      expect.objectContaining({
        config: expect.objectContaining({
          soapCallbackUrl:
            "https://a1b2.ngrok-free.app/ocpp/soap/cp-soap/ChargePointService",
          soapCallbackUrlDerived: true,
        }),
      }),
    );
  });

  it("delegates registry lane methods and resets all state", async () => {
    const { registry, service } = createFacade();

    await service.createChargePoint({
      cpId: "cp-facade",
      wsUrl: "ws://example.test/ocpp",
      connectors: 2,
      vendor: "FacadeVendor",
      model: "FacadeModel",
    });

    expect(registry.has("cp-facade")).toBe(true);
    await expect(service.listChargePoints()).resolves.toEqual([
      expect.objectContaining({
        id: "cp-facade",
        config: expect.objectContaining({
          connectors: 2,
          vendor: "FacadeVendor",
          model: "FacadeModel",
        }),
      }),
    ]);
    await expect(service.getChargePoint("cp-facade")).resolves.toEqual(
      expect.objectContaining({ id: "cp-facade" }),
    );

    await service.resetAllState();

    expect(registry.has("cp-facade")).toBe(false);
  });

  it("delegates per-CP methods to the registry service and rejects unknown cpIds", async () => {
    const { registry, service } = createFacade();
    const perCp = registry.create(
      {
        cpId: "cp-delegate",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );
    const statusSpy = vi.spyOn(perCp, "updateConnectorStatus");

    await service.sendStatusNotification("cp-delegate", 1, OCPPStatus.Charging);

    expect(statusSpy).toHaveBeenCalledWith(1, OCPPStatus.Charging, undefined);
    await expect(
      service.sendStatusNotification("missing-cp", 1, OCPPStatus.Available),
    ).rejects.toThrow("cpId not found: missing-cp");
  });

  it("applyDefaultEVSettings respects an active override instead of clobbering it (#105)", async () => {
    const { registry, service } = createFacade();
    const perCp = registry.create(
      {
        cpId: "cp-ev-default",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );

    const overrideSettings: EVSettings = {
      modelName: "Override EV",
      batteryCapacityKwh: 50,
      maxChargingPowerKw: 40,
      initialSoc: 20,
      targetSoc: 50,
    };
    const nextDefault: EVSettings = {
      modelName: "Generic EV",
      batteryCapacityKwh: 75,
      maxChargingPowerKw: 150,
      initialSoc: 20,
      targetSoc: 80,
    };

    // setEVSettings is the explicit/scenario path — it must mark an
    // override that a later default propagation can't clobber.
    perCp.setEVSettings(1, overrideSettings);

    await service.applyDefaultEVSettings(nextDefault);

    expect(perCp.getEVSettings(1)).toEqual(overrideSettings);
  });

  it("keeps an explicit override after a scenario WITHOUT evSettings completes (#105)", async () => {
    const { registry, service } = createFacade();
    const perCp = registry.create(
      {
        cpId: "cp-ev-no-scenario-ev",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );

    const overrideSettings: EVSettings = {
      modelName: "Override EV",
      batteryCapacityKwh: 50,
      maxChargingPowerKw: 40,
      initialSoc: 20,
      targetSoc: 50,
    };
    perCp.setEVSettings(1, overrideSettings);

    // A scenario that never touches EV settings runs to completion on the
    // same connector — it must NOT release the explicit override.
    const scenarioId = perCp.loadScenario(
      1,
      runnableScenario("scenario-no-ev", 1),
    );
    perCp.runScenario(1, scenarioId);
    await waitForScenarioIdle(perCp, 1, scenarioId);

    await service.applyDefaultEVSettings({
      modelName: "Generic EV",
      batteryCapacityKwh: 75,
      maxChargingPowerKw: 150,
      initialSoc: 20,
      targetSoc: 80,
    });

    expect(perCp.getEVSettings(1)).toEqual(overrideSettings);
  });

  it("releases a scenario's evSettings override when the scenario completes normally (#105)", async () => {
    // The combination nothing covered, and the one a presence-based rule got
    // wrong: a scenario that *declares* evSettings running to its natural end.
    // The stop path clears the override itself, so the stopped case passed
    // while the completed case left the connector permanently marked and every
    // later default propagation a no-op.
    const { registry, service } = createFacade();
    const perCp = registry.create(
      {
        cpId: "cp-ev-scenario-complete",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );

    const scenarioId = perCp.loadScenario(1, {
      ...runnableScenario("scenario-ev-completes", 1),
      evSettings: { targetSoc: 50 },
    });
    perCp.runScenario(1, scenarioId);
    await waitForScenarioIdle(perCp, 1, scenarioId);
    expect(perCp.getEVSettings(1).targetSoc).toBe(50);

    // The run is over and it owned the override, so the next default applies.
    await service.applyDefaultEVSettings({
      modelName: "Generic EV",
      batteryCapacityKwh: 75,
      maxChargingPowerKw: 150,
      initialSoc: 20,
      targetSoc: 80,
    });
    expect(perCp.getEVSettings(1).targetSoc).toBe(80);
  });

  it("releases a scenario's evSettings override when the scenario is stopped (#105)", async () => {
    const { registry, service } = createFacade();
    const perCp = registry.create(
      {
        cpId: "cp-ev-scenario-stop",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );

    // Parks on the STATUS_TRIGGER wait (the connector never reaches
    // Charging here) after applying its declared evSettings.
    const scenarioId = perCp.loadScenario(
      1,
      parkedScenario("scenario-with-ev", 1, { targetSoc: 50 }),
    );
    perCp.runScenario(1, scenarioId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(perCp.getEVSettings(1).targetSoc).toBe(50);

    const nextDefault: EVSettings = {
      modelName: "Generic EV",
      batteryCapacityKwh: 75,
      maxChargingPowerKw: 150,
      initialSoc: 20,
      targetSoc: 80,
    };

    // Default propagation while the scenario is active: override wins.
    await service.applyDefaultEVSettings(nextDefault);
    expect(perCp.getEVSettings(1).targetSoc).toBe(50);

    perCp.stopScenario(1, scenarioId);

    // The owning scenario stopped — the next default propagation applies.
    await service.applyDefaultEVSettings(nextDefault);
    expect(perCp.getEVSettings(1).targetSoc).toBe(80);
  });

  it("delegates per-CP subscriptions and returns the unsubscribe callback", () => {
    const { registry, service } = createFacade();
    const perCp = registry.create(
      {
        cpId: "cp-subscribe",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );
    const unsubscribe = vi.fn();
    const onEventSpy = vi.spyOn(perCp, "onEvent").mockReturnValue(unsubscribe);
    const handler = vi.fn();

    expect(service.subscribe("cp-subscribe", handler)).toBe(unsubscribe);
    expect(onEventSpy).toHaveBeenCalledWith(expect.any(Function));
    expect(() => service.subscribe("missing-cp", handler)).toThrow(
      "cpId not found: missing-cp",
    );
  });

  it("round-trips config through the injected repository and preserves omitted or blank secrets", async () => {
    const { service } = createFacade();
    const seen: Array<unknown> = [];
    const unsubscribe = service.subscribeConfig((config) => {
      seen.push(config);
    });
    const saved = simulatorConfig();

    await service.saveConfig(saved);

    expect(await service.loadConfig()).toEqual(saved);
    expect(seen).toContainEqual(saved);

    await service.saveConfig({
      ...simulatorConfig({ ChargePointID: "cp-blank" }),
      basicAuthSettings: {
        enabled: true,
        username: "updated-user",
        password: "",
      },
    });
    await service.saveConfig({
      ...simulatorConfig({ ChargePointID: "cp-omitted" }),
      basicAuthSettings: {
        enabled: true,
        username: "updated-user",
      },
    });

    const loaded = (await service.loadConfig()) as SimulatorConfigInput | null;
    expect(loaded?.ChargePointID).toBe("cp-omitted");
    expect(loaded?.basicAuthSettings).toEqual({
      enabled: true,
      username: "updated-user",
      password: "config-secret",
    });

    unsubscribe();
  });

  it("persists scenario definitions with save then list", async () => {
    const { service } = createFacade();
    const definition = scenarioDefinition("scenario-1", 1);

    await expect(
      service.saveScenarioDefinition("cp-scenario", 1, definition),
    ).resolves.toEqual(definition);

    await expect(
      service.listScenarioDefinitions("cp-scenario", 1),
    ).resolves.toEqual([definition]);
  });

  it("returns built-in scenario templates without requiring a CP", async () => {
    const { registry, service } = createFacade();

    await expect(service.getScenarioTemplates()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "essential-cp-behavior" }),
      ]),
    );
    expect(registry.list()).toHaveLength(0);
  });

  it("implements every former A1.3c global-lane method without TODO stubs", async () => {
    const source = readFileSync(
      new URL("../RegistryChargePointService.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain(["TODO lane", "A1.3c"].join(" "));

    const { db, registry, service } = createFacade();
    const autoMeter = autoMeterConfig();
    const definition = scenarioDefinition("scenario-global", 1);
    // A connector setting is saved for a charge point that exists.
    registry.create(
      {
        cpId: "cp-global",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );

    const unsubscribeConfig = service.subscribeConfig(() => undefined);
    unsubscribeConfig();

    await service.saveConfig(simulatorConfig());
    expect(await service.loadConfig()).toEqual(simulatorConfig());

    await service.saveAutoMeterConfig("cp-global", 1, autoMeter);
    await expect(service.getAutoMeterConfig("cp-global", 1)).resolves.toEqual(
      autoMeter,
    );

    await service.saveSocMeterSync("cp-global", 1, false);
    await expect(service.getSocMeterSync("cp-global", 1)).resolves.toBe(false);

    const unsubscribeScenarios = service.subscribeScenarioDefinitions(
      "cp-global",
      1,
      () => undefined,
    );
    unsubscribeScenarios();

    await expect(
      service.saveScenarioDefinition("cp-global", 1, definition),
    ).resolves.toEqual(definition);
    await expect(
      service.listScenarioDefinitions("cp-global", 1),
    ).resolves.toEqual([definition]);
    await expect(
      service.replaceConnectorScenarioDefinitions("cp-global", 1, [definition]),
    ).resolves.toEqual([definition]);
    await expect(
      service.deleteScenarioDefinition("cp-global", 1, definition.id),
    ).resolves.toBeUndefined();

    db.addLog("cp-global", 'password="secret-value"');
    await expect(service.listStoredLogs("cp-global")).resolves.toEqual([
      expect.objectContaining({
        cpId: "cp-global",
        message: 'password="[redacted]"',
      }),
    ]);
    await expect(service.clearStoredLogs("cp-global")).resolves.toBeUndefined();
    await expect(service.listStoredLogs("cp-global")).resolves.toEqual([]);

    await expect(service.getScenarioTemplates()).resolves.not.toHaveLength(0);
    await expect(service.resetAllState()).resolves.toBeUndefined();
  });

  it("run_scenario's awaitArmed option blocks the RPC response until the trigger node arms", async () => {
    const { registry, service } = createFacade();
    registry.create(
      {
        cpId: "cp-await-armed",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
        vendor: "FacadeVendor",
        model: "FacadeModel",
        basicAuth: null,
      },
      { seedDefault: false },
    );

    const scenarioId = await service.loadScenario(
      "cp-await-armed",
      1,
      delayedRemoteStartScenario("scenario-await-armed", 1, 0.2),
    );

    const before = Date.now();
    await service.runScenario("cp-await-armed", 1, scenarioId.scenarioId, {
      awaitArmed: true,
    });
    const elapsed = Date.now() - before;

    // Must have actually waited for the delay node to let the executor
    // reach the trigger — not returned the instant runScenario fired
    // (the race this closes: a caller sending the CSMS-initiated call
    // right after this resolves can no longer beat the scenario to it).
    expect(elapsed).toBeGreaterThanOrEqual(180);
    const status = await service.getScenarioStatus(
      "cp-await-armed",
      1,
      scenarioId.scenarioId,
    );
    expect(status!.state).toBe("waiting");

    await service.stopScenario("cp-await-armed", 1, scenarioId.scenarioId);
  });
});

describe("RegistryChargePointService label selection (#470)", () => {
  function labelledFleet() {
    const { registry, service } = createFacade();
    const fleet: Array<[string, Record<string, string> | undefined]> = [
      ["A", { site: "s1", env: "lab" }],
      ["B", { site: "s1", env: "prod" }],
      ["C", { site: "s2", env: "lab" }],
      ["D", undefined],
    ];
    const statusSpies = new Map(
      fleet.map(([cpId, labels]) => {
        const perCp = registry.create(
          {
            cpId,
            wsUrl: "ws://example.test/ocpp",
            connectors: 1,
            vendor: "FacadeVendor",
            model: "FacadeModel",
            basicAuth: null,
            labels,
          },
          { seedDefault: false },
        );
        return [cpId, vi.spyOn(perCp, "getStatus")] as const;
      }),
    );
    return { service, statusSpies };
  }

  it("selects the charge points carrying every pair, from init alone", () => {
    const { service, statusSpies } = labelledFleet();

    expect(service.selectChargePointIds({ site: "s1" })).toEqual(["A", "B"]);
    expect(service.selectChargePointIds({ site: "s1", env: "lab" })).toEqual([
      "A",
    ]);
    expect(service.selectChargePointIds({ site: "nowhere" })).toEqual([]);
    expect(service.selectChargePointIds({})).toEqual(["A", "B", "C", "D"]);
    expect(service.selectChargePointIds(undefined)).toEqual([
      "A",
      "B",
      "C",
      "D",
    ]);
    // Selection reads `getInit().labels`; no status snapshot is built.
    for (const spy of statusSpies.values()) expect(spy).not.toHaveBeenCalled();
  });

  it("builds a status snapshot only for the charge points that match", async () => {
    const { service, statusSpies } = labelledFleet();

    const listed = await service.listChargePoints({ env: "lab" });

    expect(listed.map((cp) => cp.id)).toEqual(["A", "C"]);
    expect(statusSpies.get("A")).toHaveBeenCalled();
    expect(statusSpies.get("C")).toHaveBeenCalled();
    expect(statusSpies.get("B")).not.toHaveBeenCalled();
    expect(statusSpies.get("D")).not.toHaveBeenCalled();
  });
});

function createFacade(registryOptions?: {
  soapPublicBaseUrl: string;
  soapPath: string;
}): {
  db: MemoryFacadeDatabase;
  registry: CPRegistry;
  service: RegistryChargePointService;
} {
  const db = new MemoryFacadeDatabase();
  const registry = new CPRegistry(new EventBus(), null, registryOptions);
  registries.push(registry);
  const service = new RegistryChargePointService(registry, {
    database: db,
    configRepository: new MemoryConfigRepository(),
    scenarioRepository: new SqliteScenarioRepository(db),
    connectorSettingsRepository: new SqliteConnectorSettingsRepository(db),
  });
  return { db, registry, service };
}

function compactSql(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

function simulatorConfig(
  overrides: Partial<SimulatorConfigInput> = {},
): SimulatorConfigInput {
  return {
    wsURL: "ws://example.test/ocpp",
    ChargePointID: "cp-config",
    connectorNumber: 1,
    tagID: "TAG-1",
    ocppVersion: "OCPP-1.6J",
    basicAuthSettings: {
      enabled: true,
      username: "config-user",
      password: "config-secret",
    },
    autoMeterValueSetting: {
      enabled: false,
      interval: 30,
      value: 10,
    },
    Experimental: {
      ChargePointIDs: [{ ChargePointID: "cp-config", ConnectorNumber: 1 }],
      TagIDs: ["TAG-1"],
    },
    BootNotification: {
      chargePointVendor: "Vendor",
      chargePointModel: "Model",
      firmwareVersion: "1.0",
    },
    ...overrides,
  };
}

function scenarioDefinition(
  id: string,
  connectorId: number,
): ScenarioDefinition {
  return {
    id,
    name: `Scenario ${id}`,
    targetType: "connector",
    targetId: connectorId,
    nodes: [],
    edges: [],
    createdAt: "2026-06-30T00:00:00.000Z",
    updatedAt: "2026-06-30T00:00:01.000Z",
    enabled: true,
  };
}

/** Start -> End: runs to natural completion immediately; no evSettings. */
function runnableScenario(id: string, connectorId: number): ScenarioDefinition {
  return {
    ...scenarioDefinition(id, connectorId),
    nodes: [
      {
        id: "start",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "end",
        type: ScenarioNodeType.END,
        position: { x: 0, y: 100 },
        data: { label: "End" },
      },
    ],
    edges: [{ id: "e-start", source: "start", target: "end" }],
    trigger: { type: "manual" },
    defaultExecutionMode: "oneshot",
  };
}

/**
 * Start -> STATUS_TRIGGER wait (a status the test never produces) -> End,
 * with declared evSettings: applies its EV settings override on start and
 * then parks so tests can exercise the running-scenario window.
 */
function parkedScenario(
  id: string,
  connectorId: number,
  evSettings: Partial<EVSettings>,
): ScenarioDefinition {
  return {
    ...scenarioDefinition(id, connectorId),
    nodes: [
      {
        id: "start",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "wait",
        type: ScenarioNodeType.STATUS_TRIGGER,
        position: { x: 0, y: 100 },
        data: { label: "Wait", targetStatus: OCPPStatus.Charging, timeout: 0 },
      },
      {
        id: "end",
        type: ScenarioNodeType.END,
        position: { x: 0, y: 200 },
        data: { label: "End" },
      },
    ],
    edges: [
      { id: "e-start", source: "start", target: "wait" },
      { id: "e-wait", source: "wait", target: "end" },
    ],
    trigger: { type: "manual" },
    defaultExecutionMode: "oneshot",
    evSettings,
  };
}

/**
 * Start -> Delay(delaySeconds) -> RemoteStartTrigger -> End. Mirrors the
 * run_scenario / RemoteStartTransaction race's graph shape: the trigger
 * only arms after the preceding node(s) run, so runScenario's fire-and-
 * forget return does not mean the scenario is listening yet.
 */
function delayedRemoteStartScenario(
  id: string,
  connectorId: number,
  delaySeconds: number,
): ScenarioDefinition {
  return {
    ...scenarioDefinition(id, connectorId),
    nodes: [
      {
        id: "start",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "delay",
        type: ScenarioNodeType.DELAY,
        position: { x: 0, y: 100 },
        data: { label: "Delay", delaySeconds },
      },
      {
        id: "trigger",
        type: ScenarioNodeType.REMOTE_START_TRIGGER,
        position: { x: 0, y: 200 },
        data: { label: "Wait RemoteStart", timeout: 0 },
      },
      {
        id: "end",
        type: ScenarioNodeType.END,
        position: { x: 0, y: 300 },
        data: { label: "End" },
      },
    ],
    edges: [
      { id: "e-start", source: "start", target: "delay" },
      { id: "e-delay", source: "delay", target: "trigger" },
      { id: "e-trigger", source: "trigger", target: "end" },
    ],
    trigger: { type: "manual" },
    defaultExecutionMode: "oneshot",
  };
}

/** Poll until the scenario's executor exits (runScenario is fire-and-forget). */
async function waitForScenarioIdle(
  perCp: ReturnType<CPRegistry["create"]>,
  connectorId: number,
  scenarioId: string,
): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const item = perCp
      .listScenarios(connectorId)
      .find((s) => s.scenarioId === scenarioId);
    if (item && !item.active) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`scenario ${scenarioId} did not complete`);
}

function autoMeterConfig(): AutoMeterValueConfig {
  return {
    enabled: true,
    curvePoints: [
      { time: 0, value: 0 },
      { time: 600, value: 12 },
    ],
    intervalSeconds: 15,
    autoCalculateInterval: false,
    stopAtTargetSoc: true,
  };
}
