import { describe, expect, test } from "bun:test";
import { StationRuntime } from "@ocpp-cp-simulator/core/cp/infrastructure/charge-point/StationRuntime";
import {
  restoreAutoTrafficFromDatabase,
  restoreConnectorRuntimeFromDatabase,
  type RuntimePersistenceHost,
} from "../runtimePersistence";

function host(over: {
  database?: unknown;
  connectorIds?: number[];
  snapshots?: Record<number, unknown>;
  setAutoTraffic?: (id: number, cfg: unknown) => void;
}) {
  const restored: [number, unknown][] = [];
  const connectors = new Map<number, unknown>(
    (over.connectorIds ?? []).map((id) => [
      id,
      { restoreRuntimeSnapshot: (s: unknown) => restored.push([id, s]) },
    ]),
  );
  const chargePoint = {
    connectors,
    connectorWiring: {
      levels: { underLevels: (_id: number, stored: unknown) => stored },
    },
    stationStore: {
      loadConnector: (id: number) => over.snapshots?.[id] ?? null,
    },
  };
  const h = {
    chargePoint,
    runtime: new StationRuntime(chargePoint as never),
    init: { cpId: "CP1" },
    database: over.database === undefined ? {} : over.database,
    pendingScenarioResumes: new Map(),
    scenarioPositionByConnector: new Map(),
    setAutoTrafficConfig: over.setAutoTraffic ?? (() => {}),
  } as unknown as RuntimePersistenceHost;
  return { h, restored };
}

describe("restoreConnectorRuntimeFromDatabase", () => {
  test("without a database nothing is restored", () => {
    const { h, restored } = host({
      database: null,
      connectorIds: [1],
      snapshots: { 1: { x: 1 } },
    });
    expect(restoreConnectorRuntimeFromDatabase(h)).toBe(0);
    expect(restored).toEqual([]);
  });

  test("counts the connectors that had a snapshot and applies each one", () => {
    const { h, restored } = host({
      connectorIds: [1, 2, 3],
      snapshots: { 1: { a: 1 }, 3: { a: 3 } },
    });
    expect(restoreConnectorRuntimeFromDatabase(h)).toBe(2);
    expect(restored).toEqual([
      [1, { a: 1 }],
      [3, { a: 3 }],
    ]);
  });

  test("a stored scenario position is kept in both maps for the resume", () => {
    const position = { scenarioId: "s", nodeId: "n" };
    const { h } = host({
      connectorIds: [1, 2],
      snapshots: { 1: { scenarioPosition: position }, 2: {} },
    });
    restoreConnectorRuntimeFromDatabase(h);
    expect(h.pendingScenarioResumes.get(1)).toBe(position as never);
    expect(h.scenarioPositionByConnector.get(1)).toBe(position as never);
    expect(h.pendingScenarioResumes.has(2)).toBe(false);
    expect(h.scenarioPositionByConnector.has(2)).toBe(false);
  });

  test("no connectors restores nothing", () => {
    expect(
      restoreConnectorRuntimeFromDatabase(host({ connectorIds: [] }).h),
    ).toBe(0);
  });
});

describe("restoreAutoTrafficFromDatabase", () => {
  const repo = (configs: Record<number, unknown>) => ({
    loadAutoTrafficConfig: async (_cp: string, id: number) =>
      (configs[id] ?? null) as never,
  });

  test("without a database nothing is started", async () => {
    const { h } = host({ database: null, connectorIds: [1] });
    expect(
      await restoreAutoTrafficFromDatabase(h, repo({ 1: { enabled: true } })),
    ).toBe(0);
  });

  test("starts only the enabled configs", async () => {
    const started: [number, unknown][] = [];
    const { h } = host({
      connectorIds: [1, 2, 3],
      setAutoTraffic: (id, cfg) => started.push([id, cfg]),
    });
    const n = await restoreAutoTrafficFromDatabase(
      h,
      repo({ 1: { enabled: true }, 2: { enabled: false } }),
    );
    expect(n).toBe(1);
    expect(started).toEqual([[1, { enabled: true }]]);
  });

  test("a config that no longer validates does not stop the others", async () => {
    const started: number[] = [];
    const { h } = host({
      connectorIds: [1, 2],
      setAutoTraffic: (id) => {
        if (id === 1) throw new Error("invalid now");
        started.push(id);
      },
    });
    const n = await restoreAutoTrafficFromDatabase(
      h,
      repo({ 1: { enabled: true }, 2: { enabled: true } }),
    );
    expect(n).toBe(1);
    expect(started).toEqual([2]);
  });

  test("asks the repository with the charge point id", async () => {
    const asked: [string, number][] = [];
    const { h } = host({ connectorIds: [4] });
    await restoreAutoTrafficFromDatabase(h, {
      loadAutoTrafficConfig: async (cp, id) => {
        asked.push([cp, id]);
        return null;
      },
    });
    expect(asked).toEqual([["CP1", 4]]);
  });
});
