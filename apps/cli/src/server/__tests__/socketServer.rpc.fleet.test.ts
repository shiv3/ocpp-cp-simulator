import { describe, expect, it, vi } from "vitest";

vi.mock("@socket.io/bun-engine", () => ({
  Server: class MockEngine {},
}));

import { ARRAY_MAX_ITEMS } from "@ocpp-cp-simulator/contracts/index";
import { connectFacade, registryOf } from "./socketRpcKit";

describe("socket.io rpc dispatch", () => {
  it("cp.bulk refuses a match past the result cap before acting (#470)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() =>
        Array.from({ length: ARRAY_MAX_ITEMS + 1 }, (_, i) => `CP${i}`),
      ),
      reset: vi.fn(),
    };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      method: "cp.bulk",
      params: { labels: { site: "s1" }, action: "reset" },
    });

    expect(ack.ok).toBe(false);
    if (ack.ok) return;
    expect(ack.error).toMatchObject({ code: "invalid_params" });
    expect(facade.reset).not.toHaveBeenCalled();
  });

  it("cp.bulk reports a charge point removed between selection and action (#470)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() => ["KEPT", "GONE"]),
      reset: vi.fn(async (cpId: string) => {
        if (cpId === "GONE") throw new Error(`cpId not found: ${cpId}`);
      }),
    };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      method: "cp.bulk",
      params: { labels: { site: "s1" }, action: "reset" },
    });

    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    const result = ack.result as {
      matched: string[];
      succeeded: string[];
      failed: Array<{ cpId: string; reason: string }>;
    };
    expect(result.matched).toEqual(["KEPT", "GONE"]);
    expect(result.succeeded).toEqual(["KEPT"]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].cpId).toBe("GONE");
    expect(result.failed[0].reason).not.toBe("");
  });

  it("cp.scenario.run starts the template on each match and reports scenario ids (#486)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() => ["A", "B", "GONE"]),
      runScenarioTemplate: vi.fn(async (cpId: string) => {
        if (cpId === "GONE") throw new Error(`cpId not found: ${cpId}`);
        return { scenarioId: `sc-${cpId}` };
      }),
    };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      method: "cp.scenario.run",
      params: {
        labels: { site: "s1" },
        connector: 2,
        templateId: "basic-charge",
        once: true,
      },
    });

    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    const result = ack.result as {
      matched: string[];
      started: Array<{ cpId: string; scenarioId: string }>;
      failed: Array<{ cpId: string; reason: string }>;
    };
    expect(facade.selectChargePointIds).toHaveBeenCalledWith({ site: "s1" });
    expect(facade.runScenarioTemplate).toHaveBeenCalledWith(
      "A",
      "basic-charge",
      expect.objectContaining({ connectorId: 2, once: true }),
    );
    expect(result.matched).toEqual(["A", "B", "GONE"]);
    expect(result.started).toEqual([
      { cpId: "A", scenarioId: "sc-A" },
      { cpId: "B", scenarioId: "sc-B" },
    ]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].cpId).toBe("GONE");
  });

  it("cp.scenario.run refuses a match past the result cap before acting (#486)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() =>
        Array.from({ length: ARRAY_MAX_ITEMS + 1 }, (_, i) => `CP${i}`),
      ),
      runScenarioTemplate: vi.fn(),
    };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      method: "cp.scenario.run",
      params: { labels: { site: "s1" }, connector: 1, templateId: "t" },
    });

    expect(ack).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(facade.runScenarioTemplate).not.toHaveBeenCalled();
  });

  it("cp.network_sim.save saves the layer per match and reports a SOAP or removed charge point as failed (#487)", async () => {
    const config = { enabled: true, rules: {} };
    const facade = {
      selectChargePointIds: vi.fn(() => ["WS1", "SOAP", "GONE", "WS2"]),
      saveNetworkSimCp: vi.fn(async () => undefined),
    };
    const socket = connectFacade(
      facade,
      registryOf({ WS1: false, WS2: false, SOAP: true }),
    );

    const ack = await socket.emitRpc({
      method: "cp.network_sim.save",
      params: { labels: { site: "s1" }, config },
    });

    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    const result = ack.result as {
      matched: string[];
      succeeded: string[];
      failed: Array<{ cpId: string; reason: string }>;
    };
    expect(facade.selectChargePointIds).toHaveBeenCalledWith({ site: "s1" });
    expect(facade.saveNetworkSimCp.mock.calls).toEqual([
      ["WS1", config],
      ["WS2", config],
    ]);
    expect(result.matched).toEqual(["WS1", "SOAP", "GONE", "WS2"]);
    expect(result.succeeded).toEqual(["WS1", "WS2"]);
    expect(result.failed.map((f) => f.cpId)).toEqual(["SOAP", "GONE"]);
    expect(result.failed[0].reason).toContain("soap_unsupported");
  });

  it("cp.network_sim.save clears the layers with config null (#487)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() => ["A"]),
      saveNetworkSimCp: vi.fn(async () => undefined),
    };
    const socket = connectFacade(facade, registryOf({ A: false }));

    const ack = await socket.emitRpc({
      method: "cp.network_sim.save",
      params: { labels: { site: "s1" }, config: null },
    });

    expect(ack.ok).toBe(true);
    expect(facade.saveNetworkSimCp).toHaveBeenCalledWith("A", null);
  });

  it("cp.network_sim.save refuses an invalid config before touching any charge point (#487)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() => ["A"]),
      saveNetworkSimCp: vi.fn(),
    };
    const socket = connectFacade(facade, registryOf({ A: false }));

    const ack = await socket.emitRpc({
      method: "cp.network_sim.save",
      params: { labels: { site: "s1" }, config: { enabled: "yes" } },
    });

    expect(ack).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(facade.saveNetworkSimCp).not.toHaveBeenCalled();
  });

  it("cp.network_sim.save refuses a match past the result cap before acting (#487)", async () => {
    const facade = {
      selectChargePointIds: vi.fn(() =>
        Array.from({ length: ARRAY_MAX_ITEMS + 1 }, (_, i) => `CP${i}`),
      ),
      saveNetworkSimCp: vi.fn(),
    };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      method: "cp.network_sim.save",
      params: { labels: { site: "s1" }, config: null },
    });

    expect(ack).toMatchObject({ ok: false, error: { code: "invalid_params" } });
    expect(facade.saveNetworkSimCp).not.toHaveBeenCalled();
  });
});
