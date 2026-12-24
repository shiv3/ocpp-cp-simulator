import { describe, expect, it } from "bun:test";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";

// SPEC-10: a cpId longer than the 256 characters the RPC envelope and the
// CP event envelope allow was created, then could not be addressed by any
// CP command and made each of its events fail the envelope's parse.
function setup() {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  return { registry, deps: createRuntimeDeps({ registry, bus }) };
}

function createParams(cpId: string) {
  return {
    cpId,
    wsUrl: "ws://127.0.0.1:65534/never",
    connectors: 1,
    vendor: "test",
    model: "test",
    autoConnect: false,
  };
}

describe("cp.create cpId bound (SPEC-10)", () => {
  it("refuses a cpId longer than the envelope allows and creates nothing", async () => {
    const { deps, registry } = setup();
    await expect(
      runRpc(deps, {
        method: "cp.create",
        params: createParams("x".repeat(257)),
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect(registry.list()).toHaveLength(0);
  });

  it("creates a cpId of exactly 256 characters, which a CP command can address", async () => {
    const { deps, registry } = setup();
    const cpId = "x".repeat(256);
    try {
      await runRpc(deps, { method: "cp.create", params: createParams(cpId) });
      expect(
        await runRpc(deps, { cpId, method: "status", params: {} }),
      ).toBeDefined();
    } finally {
      registry.remove(cpId);
    }
  });
});
