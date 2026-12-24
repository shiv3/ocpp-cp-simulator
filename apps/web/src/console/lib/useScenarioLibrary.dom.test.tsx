// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { DataContext } from "../../data/providers/DataProvider";
import {
  createFakeChargePointService,
  scenarioDefinitionsKey,
} from "../test/harness";
import { useScenarioLibrary } from "./useScenarioLibrary";

function connector(id: number): ChargePointSnapshot["connectors"][number] {
  return {
    id,
    status: "Available" as ChargePointSnapshot["connectors"][number]["status"],
    availability: "Operative",
    meterValue: 0,
    transactionId: null,
    soc: null,
    mode: "manual",
    autoResetToAvailable: false,
    autoMeterValueConfig: null,
    evSettings: null,
    chargingProfile: null,
    chargingProfiles: [],
    transactionStartTime: null,
    transactionTagId: null,
    transactionBatteryCapacityKwh: null,
  };
}

const CP: ChargePointSnapshot = {
  id: "CP-1",
  status: "Available" as ChargePointSnapshot["status"],
  error: "",
  connectors: [connector(1)],
};
const CHARGE_POINTS = [CP];

function scenario(id: string): ScenarioDefinition {
  return {
    id,
    name: id,
    targetType: "connector",
    targetId: 1,
    nodes: [],
    edges: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Reads of each scope, answered by hand in the order the test chooses. */
function controllableReads() {
  const pending: Array<{
    key: string;
    resolve: (defs: ScenarioDefinition[]) => void;
  }> = [];
  const read = vi.fn(
    (cpId: string, connectorId: number | null) =>
      new Promise<ScenarioDefinition[]>((resolve) => {
        pending.push({
          key: scenarioDefinitionsKey(cpId, connectorId),
          resolve,
        });
      }),
  );
  /** Answers every read made so far with `answer(key)`. */
  const answerAll = (answer: (key: string) => ScenarioDefinition[]) => {
    for (const p of pending.splice(0)) p.resolve(answer(p.key));
  };
  return { read, answerAll, pending };
}

let latest: ReturnType<typeof useScenarioLibrary> | null = null;
function Probe() {
  latest = useScenarioLibrary(CHARGE_POINTS);
  return null;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const connectorIds = () => latest!.items.map((i) => i.scenario.id);

describe("useScenarioLibrary charge point definitions", () => {
  let root: Root | null = null;

  beforeAll(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    latest = null;
    document.body.innerHTML = "";
  });

  async function mount() {
    const reads = controllableReads();
    const service = createFakeChargePointService({
      snapshots: CHARGE_POINTS,
      listScenarioDefinitions: reads.read,
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <DataContext.Provider
          value={{
            mode: "remote",
            serverUrl: "http://test",
            defaultEvSettings: null,
            setDefaultEvSettings: () => {},
            chargePointService: service,
          }}
        >
          <Probe />
        </DataContext.Provider>,
      );
    });
    const push = (connectorId: number | null, defs: ScenarioDefinition[]) => {
      const handlers = service.__handlers.subscribeScenarioDefinitions.get(
        scenarioDefinitionsKey(CP.id, connectorId),
      );
      expect(handlers?.size).toBeGreaterThan(0);
      for (const handler of handlers!) handler(defs);
    };
    return { reads, push };
  }

  it("keeps a pushed update when an older full refresh answers after it", async () => {
    const { reads, push } = await mount();
    const connectorKey = scenarioDefinitionsKey(CP.id, 1);

    // Initial read: connector 1 holds A.
    reads.answerAll((key) => (key === connectorKey ? [scenario("A")] : []));
    await settle();
    expect(connectorIds()).toEqual(["A"]);

    // A full refresh starts and reads the old state (A) ...
    let refreshed: Promise<void> | undefined;
    await act(async () => {
      refreshed = latest!.refresh();
    });
    expect(reads.pending.length).toBeGreaterThan(0);

    // ... meanwhile the definitions change to B and the change is pushed ...
    await act(async () => {
      push(1, [scenario("B")]);
    });
    expect(connectorIds()).toEqual(["B"]);

    // ... and only then the stale refresh answers with A.
    await act(async () => {
      reads.answerAll((key) => (key === connectorKey ? [scenario("A")] : []));
      await refreshed;
    });
    await settle();

    expect(connectorIds()).toEqual(["B"]);
    expect(latest!.isLoading).toBe(false);
  });

  it("still applies the refresh to scopes that received no push", async () => {
    const { reads, push } = await mount();
    const cpKey = scenarioDefinitionsKey(CP.id, null);
    const connectorKey = scenarioDefinitionsKey(CP.id, 1);
    reads.answerAll(() => []);
    await settle();
    expect(connectorIds()).toEqual([]);

    let refreshed: Promise<void> | undefined;
    await act(async () => {
      refreshed = latest!.refresh();
    });
    await act(async () => {
      push(1, [scenario("pushed")]);
    });
    await act(async () => {
      reads.answerAll((key) =>
        key === cpKey
          ? [{ ...scenario("cp-wide"), targetType: "chargePoint" }]
          : key === connectorKey
            ? []
            : [],
      );
      await refreshed;
    });
    await settle();

    expect(connectorIds().sort()).toEqual(["cp-wide", "pushed"]);
  });
});
