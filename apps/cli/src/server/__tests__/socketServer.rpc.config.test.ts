import { describe, expect, it, vi } from "vitest";

vi.mock("@socket.io/bun-engine", () => ({
  Server: class MockEngine {},
}));

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRegistryEventBridge } from "../registryEvents";
import { registerSocketHandlers } from "../socketServer";
import { type SimulatorConfigInput } from "@ocpp-cp-simulator/contracts/index";
import {
  FakeIo,
  FakeSocket,
  chargePointSnapshot,
  expectNoWireSecrets,
  memoryConfigRepository,
  secretChargePointSnapshot,
  secretSimulatorConfig,
  simulatorConfig,
} from "./socketRpcKit";

describe("socket.io rpc dispatch", () => {
  it("returns redacted config.get results", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const facade = {
      loadConfig: vi.fn().mockResolvedValue(secretSimulatorConfig()),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      chargePointService: facade as never,
    });
    io.connect(socket);

    const ack = await socket.emitRpc({
      method: "config.get",
      params: {},
    });

    expect(ack.ok).toBe(true);
    expect(facade.loadConfig).toHaveBeenCalledTimes(1);
    if (!ack.ok) return;
    const result = ack.result as {
      wsURL: string;
      basicAuthSettings: Record<string, unknown>;
    };
    expect(result.basicAuthSettings).toEqual({
      enabled: true,
      username: "user",
    });
    expect(result.wsURL).toBe("ws://example.test/ocpp");
    expect("password" in result.basicAuthSettings).toBe(false);
    expectNoWireSecrets(result);
  });

  it("deep-redacts every socket read and subscribe snapshot that carries CP config", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const snapshot = secretChargePointSnapshot();
    const facade = {
      listChargePoints: vi.fn().mockResolvedValue([snapshot]),
      getChargePoint: vi.fn().mockResolvedValue(snapshot),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      chargePointService: facade as never,
    });
    io.connect(socket);

    const reads = [
      {
        label: "cp.list",
        request: { method: "cp.list", params: {} },
      },
      {
        label: "getChargePoint/status",
        request: { cpId: "cp-redact", method: "status", params: {} },
      },
      {
        label: "registry subscribe snapshot",
        request: { method: "events.subscribe", params: { scope: "registry" } },
      },
      {
        label: "star subscribe snapshot",
        request: { method: "events.subscribe", params: { scope: "*" } },
      },
    ];

    for (const { label, request } of reads) {
      const ack = await socket.emitRpc(request);
      expect(ack.ok, label).toBe(true);
      if (!ack.ok) continue;
      expectNoWireSecrets(ack.result);
    }

    expect(facade.listChargePoints).toHaveBeenCalledTimes(3);
    expect(facade.getChargePoint).toHaveBeenCalledWith("cp-redact");
  });

  it("accepts create/update secrets as write-only inputs without echoing them", async () => {
    const bus = new EventBus();
    const existing = {
      getInit: () => ({
        cpId: "cp-write",
        wsUrl: "wss://old-user:wire-url-secret@example.test/ocpp",
        connectors: 1,
        vendor: "Vendor",
        model: "Model",
        basicAuth: { username: "existing-user", password: "wire-basic-secret" },
        ocppVersion: "OCPP-1.6J",
        securityProfile: 3,
        authorizationKey: "wire-authorization-key",
        cpoName: "Example CPO",
        tls: {
          ca: "wire-tls-ca-material",
          cert: "wire-tls-cert-material",
          key: "wire-tls-key-material",
          serverName: "old.example.test",
        },
        tlsCaPath: "/safe/ca.pem",
        tlsCertPath: "/safe/cert.pem",
        tlsKeyPath: "/safe/key.pem",
      }),
    };
    const registry = {
      get: vi.fn((cpId: string) => (cpId === "cp-write" ? existing : null)),
      has: vi.fn(() => false),
      list: vi.fn(() => []),
      canDeriveSoapCallbackUrl: vi.fn(() => false),
    };
    const facade = {
      createChargePoint: vi.fn().mockResolvedValue(undefined),
      updateChargePoint: vi.fn().mockResolvedValue(undefined),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, {
      registry: registry as never,
      bus,
      database: null,
      chargePointService: facade as never,
    });
    io.connect(socket);

    const createAck = await socket.emitRpc({
      method: "cp.create",
      params: {
        cpId: "cp-create",
        wsUrl: "wss://new-user:wire-url-secret@example.test/ocpp",
        connectors: 1,
        vendor: "Vendor",
        model: "Model",
        basicAuth: { username: "new-user", password: "wire-basic-secret" },
        ocppVersion: "OCPP-1.6J",
        securityProfile: 3,
        authorizationKey: "wire-authorization-key",
        tls: {
          ca: "wire-tls-ca-material",
          cert: "wire-tls-cert-material",
          key: "wire-tls-key-material",
          serverName: "new.example.test",
        },
      },
    });
    expect(createAck.ok).toBe(true);
    if (createAck.ok) expectNoWireSecrets(createAck.result);
    expect(facade.createChargePoint).toHaveBeenCalledWith(
      expect.objectContaining({
        cpId: "cp-create",
        basicAuth: { username: "new-user", password: "wire-basic-secret" },
        tls: expect.objectContaining({
          ca: "wire-tls-ca-material",
          cert: "wire-tls-cert-material",
          key: "wire-tls-key-material",
        }),
      }),
    );

    const blankUpdateAck = await socket.emitRpc({
      method: "cp.update",
      params: {
        cpId: "cp-write",
        wsUrl: "wss://updated.example.test/ocpp",
        connectors: 2,
        vendor: "Vendor",
        model: "Model",
        basicAuth: { username: "updated-user", password: "" },
        ocppVersion: "OCPP-1.6J",
        tls: { serverName: "updated.example.test" },
      },
    });
    expect(blankUpdateAck.ok).toBe(true);
    if (blankUpdateAck.ok) expectNoWireSecrets(blankUpdateAck.result);

    const omittedUpdateAck = await socket.emitRpc({
      method: "cp.update",
      params: {
        cpId: "cp-write",
        wsUrl: "wss://omitted.example.test/ocpp",
        connectors: 2,
        vendor: "Vendor",
        model: "Model",
        ocppVersion: "OCPP-1.6J",
      },
    });
    expect(omittedUpdateAck.ok).toBe(true);
    if (omittedUpdateAck.ok) expectNoWireSecrets(omittedUpdateAck.result);

    expect(facade.updateChargePoint).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        cpId: "cp-write",
        basicAuth: {
          username: "updated-user",
          password: "wire-basic-secret",
        },
        tls: expect.objectContaining({
          ca: "wire-tls-ca-material",
          cert: "wire-tls-cert-material",
          key: "wire-tls-key-material",
          serverName: "updated.example.test",
        }),
      }),
    );
    expect(facade.updateChargePoint).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        cpId: "cp-write",
        basicAuth: {
          username: "existing-user",
          password: "wire-basic-secret",
        },
        tls: expect.objectContaining({
          ca: "wire-tls-ca-material",
          cert: "wire-tls-cert-material",
          key: "wire-tls-key-material",
          serverName: "old.example.test",
        }),
      }),
    );
  });

  it("redacts facade CP snapshots at the socket boundary", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const snapshot = chargePointSnapshot();
    const facade = {
      listChargePoints: vi.fn().mockResolvedValue([snapshot]),
      getChargePoint: vi.fn().mockResolvedValue(snapshot),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      chargePointService: facade as never,
    });
    io.connect(socket);

    const listAck = await socket.emitRpc({
      method: "cp.list",
      params: {},
    });
    const statusAck = await socket.emitRpc({
      cpId: "cp-redact",
      method: "status",
      params: {},
    });

    expect(listAck.ok).toBe(true);
    expect(statusAck.ok).toBe(true);
    expect(facade.listChargePoints).toHaveBeenCalledTimes(1);
    expect(facade.getChargePoint).toHaveBeenCalledWith("cp-redact");
    if (!listAck.ok || !statusAck.ok) return;
    expect(listAck.result).toEqual([
      expect.objectContaining({
        cpId: "cp-redact",
        wsUrl: "ws://example.test/ocpp",
        basicAuth: { username: "user" },
      }),
    ]);
    expect(statusAck.result).toEqual(
      expect.objectContaining({
        id: "cp-redact",
        config: expect.objectContaining({
          wsUrl: "ws://example.test/ocpp",
          basicAuth: { username: "user" },
        }),
      }),
    );
    expect(JSON.stringify(listAck.result)).not.toContain("secret");
    expect(JSON.stringify(statusAck.result)).not.toContain("secret");
  });

  it("preserves the stored config password on omitted or blank config.save secrets", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const store = { value: simulatorConfig() as SimulatorConfigInput | null };
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      configRepository: memoryConfigRepository(store),
    });
    io.connect(socket);

    const blankAck = await socket.emitRpc({
      method: "config.save",
      params: {
        config: {
          ...simulatorConfig(),
          ChargePointID: "cp-updated",
          basicAuthSettings: {
            enabled: true,
            username: "user",
            password: "",
          },
        },
      },
    });
    expect(blankAck.ok).toBe(true);

    const omittedAck = await socket.emitRpc({
      method: "config.save",
      params: {
        config: {
          ...simulatorConfig({ ChargePointID: "cp-updated-again" }),
          basicAuthSettings: {
            enabled: true,
            username: "user",
          },
        },
      },
    });
    expect(omittedAck.ok).toBe(true);

    expect(store.value?.ChargePointID).toBe("cp-updated-again");
    expect(store.value?.basicAuthSettings.password).toBe("secret");
  });

  it("emits a redacted config-changed event after config.save", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const store = { value: simulatorConfig() as SimulatorConfigInput | null };
    const io = new FakeIo();
    const socket = new FakeSocket();
    const bridge = createRegistryEventBridge(io as never, { registry, bus });

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      configRepository: memoryConfigRepository(store),
      registryEvents: bridge,
    });
    io.connect(socket);

    const ack = await socket.emitRpc({
      method: "config.save",
      params: { config: secretSimulatorConfig() },
    });

    expect(ack.ok).toBe(true);
    const emitted = io.emitted.find(
      (entry) =>
        (entry.payload as { kind?: string }).kind === "config" &&
        (entry.payload as { event?: string }).event === "config-changed",
    );
    expect(emitted).toBeDefined();
    expect(emitted?.event).toBe("event");
    expect(emitted?.rooms).toEqual(["config", "*"]);
    expect(emitted?.payload).toMatchObject({
      kind: "config",
      event: "config-changed",
      config: {
        wsURL: "ws://example.test/ocpp",
        basicAuthSettings: { enabled: true, username: "user" },
      },
    });
    expectNoWireSecrets(emitted?.payload);
    bridge.close();
  });
});
