import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@socket.io/bun-engine", () => ({
  Server: class MockEngine {},
}));

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRegistryEventBridge } from "../registryEvents";
import { registerSocketHandlers } from "../socketServer";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  FakeIo,
  FakeSocket,
  memoryScenarioRepository,
  scenarioDefinition,
} from "./socketRpcKit";

describe("socket.io rpc dispatch", () => {
  it("returns scenario templates without a CP", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, { registry, bus, database: null });
    io.connect(socket);

    const ack = await socket.emitRpc({
      method: "scenario.templates",
      params: {},
    });

    expect(ack.ok).toBe(true);
    expect(registry.list()).toHaveLength(0);
    if (!ack.ok) return;
    expect(ack.result).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "essential-cp-behavior" }),
      ]),
    );
  });

  it("emits scenario-definitions-changed events with the connector definition list", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const scenarioRepository = memoryScenarioRepository();
    const io = new FakeIo();
    const socket = new FakeSocket();
    const bridge = createRegistryEventBridge(io as never, { registry, bus });
    const first = scenarioDefinition("first");
    const second = scenarioDefinition("second");

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      scenarioRepository,
      registryEvents: bridge,
    });
    io.connect(socket);

    await expect(
      socket.emitRpc({
        method: "scenario.definitions.save",
        params: {
          cpId: "cp-alpha",
          connectorId: 1,
          definition: first,
        },
      }),
    ).resolves.toMatchObject({ ok: true, result: first });

    await expect(
      socket.emitRpc({
        method: "scenario.definitions.replace",
        params: {
          cpId: "cp-alpha",
          connectorId: 1,
          definitions: [first, second],
        },
      }),
    ).resolves.toMatchObject({ ok: true, result: [first, second] });

    await expect(
      socket.emitRpc({
        method: "scenario.definitions.delete",
        params: {
          cpId: "cp-alpha",
          connectorId: 1,
          definitionId: first.id,
        },
      }),
    ).resolves.toMatchObject({ ok: true, result: { ok: true } });

    const payloads = io.emitted
      .map((entry) => entry.payload)
      .filter(
        (
          payload,
        ): payload is {
          kind: "scenario-definitions";
          event: "scenario-definitions-changed";
          cpId: string;
          connectorId: number | null;
          definitions: ScenarioDefinition[];
        } => (payload as { kind?: string }).kind === "scenario-definitions",
      );

    expect(payloads).toHaveLength(3);
    expect(
      payloads.map((payload) => payload.definitions.map((d) => d.id)),
    ).toEqual([["first"], ["first", "second"], ["second"]]);
    expect(payloads[0]).toMatchObject({
      event: "scenario-definitions-changed",
      cpId: "cp-alpha",
      connectorId: 1,
    });
    expect(
      io.emitted
        .filter(
          (entry) =>
            (entry.payload as { kind?: string }).kind ===
            "scenario-definitions",
        )
        .every((entry) =>
          ["scenario-definitions", "cp-alpha", "*"].every((room) =>
            entry.rooms.includes(room),
          ),
        ),
    ).toBe(true);
    bridge.close();
  });

  it("rejects load_scenario/run_scenario_file when the target file isn't a scenario", async () => {
    const bus = new EventBus();
    const service = {
      loadScenario: vi.fn(),
      runScenario: vi.fn(),
      isScenarioRunning: vi.fn().mockReturnValue(false),
    };
    const registry = {
      get: vi.fn((cpId: string) => (cpId === "cp-alpha" ? service : undefined)),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();
    const tmpDir = mkdtempSync(join(tmpdir(), "ocpp-rpc-scenario-reject-"));
    const notAScenarioFile = join(tmpDir, "not-a-scenario.json");
    writeFileSync(notAScenarioFile, JSON.stringify({ some: "other data" }));

    try {
      registerSocketHandlers(io as never, {
        registry: registry as never,
        bus,
        database: null,
      });
      io.connect(socket);

      const loadAck = await socket.emitRpc({
        cpId: "cp-alpha",
        method: "load_scenario",
        params: { connector: 1, file: notAScenarioFile },
      });
      expect(loadAck.ok).toBe(false);
      if (!loadAck.ok)
        expect(loadAck.error).toMatchObject({ code: "invalid_params" });

      const runAck = await socket.emitRpc({
        cpId: "cp-alpha",
        method: "run_scenario_file",
        params: { connector: 1, file: notAScenarioFile },
      });
      expect(runAck.ok).toBe(false);

      expect(service.loadScenario).not.toHaveBeenCalled();
      expect(service.runScenario).not.toHaveBeenCalled();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("issue #214: warns but still loads a schema-invalid (yet structurally valid) scenario file via load_scenario/run_scenario_file", async () => {
    const bus = new EventBus();
    const service = {
      loadScenario: vi.fn().mockReturnValue("schema-warn-scenario"),
      runScenario: vi.fn(),
      isScenarioRunning: vi.fn().mockReturnValue(false),
    };
    const registry = {
      get: vi.fn((cpId: string) => (cpId === "cp-alpha" ? service : undefined)),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();
    const tmpDir = mkdtempSync(
      join(tmpdir(), "ocpp-rpc-scenario-schema-warn-"),
    );
    // Structurally valid per isScenarioDefinitionShape (id/name/targetType/
    // nodes[]/edges[]) but schema-invalid: delaySeconds must be a number.
    const invalidSchemaFile = join(tmpDir, "invalid-schema.json");
    writeFileSync(
      invalidSchemaFile,
      JSON.stringify({
        id: "schema-invalid",
        name: "Schema invalid",
        targetType: "connector",
        targetId: 1,
        nodes: [
          {
            id: "start",
            type: "start",
            position: { x: 0, y: 0 },
            data: { label: "Start" },
          },
          {
            id: "wait",
            type: "delay",
            position: { x: 0, y: 0 },
            data: { label: "Wait", delaySeconds: "not-a-number" },
          },
        ],
        edges: [{ id: "e", source: "start", target: "wait" }],
      }),
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      registerSocketHandlers(io as never, {
        registry: registry as never,
        bus,
        database: null,
      });
      io.connect(socket);

      const loadAck = await socket.emitRpc({
        cpId: "cp-alpha",
        method: "load_scenario",
        params: { connector: 1, file: invalidSchemaFile },
      });
      expect(loadAck).toMatchObject({ ok: true });
      expect(service.loadScenario).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ id: "schema-invalid" }),
      );

      const runAck = await socket.emitRpc({
        cpId: "cp-alpha",
        method: "run_scenario_file",
        params: { connector: 1, file: invalidSchemaFile },
      });
      expect(runAck).toMatchObject({
        ok: true,
        result: { scenarioId: "schema-warn-scenario" },
      });
      expect(service.runScenario).toHaveBeenCalledWith(
        1,
        "schema-warn-scenario",
      );

      expect(warnSpy).toHaveBeenCalled();
      expect(
        warnSpy.mock.calls.some((call) =>
          String(call[0]).includes("packages/core/schema/scenario.schema.json"),
        ),
      ).toBe(true);
    } finally {
      warnSpy.mockRestore();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
