import { describe, expect, it } from "bun:test";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";

/**
 * `cp.create` seeds the built-in Essential CP Behavior scenario on every
 * connector: it plugs a vehicle in on connect and takes over the meter of the
 * first remote start. A program that drives the station itself passes
 * `seedDefaultScenario: false` and gets an empty bay.
 */
function setup() {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  return { deps: createRuntimeDeps({ registry, bus }), registry };
}

const params = (cpId: string, extra: Record<string, unknown> = {}) => ({
  cpId,
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 2,
  vendor: "test",
  model: "test",
  ...extra,
});

describe("cp.create seedDefaultScenario", () => {
  it("seeds the default scenario by default", async () => {
    const { deps, registry } = setup();
    await runRpc(deps, { method: "cp.create", params: params("SEEDED") });
    const svc = registry.get("SEEDED")!;
    expect(svc.listScenarios(1).length).toBeGreaterThan(0);
    expect(svc.listScenarios(2).length).toBeGreaterThan(0);
  });

  it("creates an empty bay with seedDefaultScenario: false", async () => {
    const { deps, registry } = setup();
    await runRpc(deps, {
      method: "cp.create",
      params: params("EMPTY", { seedDefaultScenario: false }),
    });
    const svc = registry.get("EMPTY")!;
    expect(svc.listScenarios(1)).toEqual([]);
    expect(svc.listScenarios(2)).toEqual([]);
  });

  it("honours it per station of cp.create_many", async () => {
    const { deps, registry } = setup();
    await runRpc(deps, {
      method: "cp.create_many",
      params: {
        wsUrl: "ws://127.0.0.1:65534/never",
        connectors: 2,
        idPattern: "BAY-{n}",
        count: 2,
        seedDefaultScenario: false,
      },
    });
    for (const id of ["BAY-1", "BAY-2"]) {
      expect(registry.get(id)!.listScenarios(1)).toEqual([]);
    }
  });
});
