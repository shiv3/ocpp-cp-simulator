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
import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import {
  ARRAY_MAX_ITEMS,
  STR_64K_MAX,
  type SimulatorConfigInput,
} from "@ocpp-cp-simulator/contracts/index";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";

type Handler = (...args: unknown[]) => void;
type RpcAck = { ok: true; result: unknown } | { ok: false; error: unknown };

class FakeIo {
  connectionHandler: Handler | null = null;
  readonly emitted: Array<{
    rooms: string[];
    event: string;
    payload: unknown;
  }> = [];
  private emitRooms: string[] = [];

  readonly use = vi.fn(() => this);

  readonly on = vi.fn((event: string, handler: Handler) => {
    if (event === "connection") this.connectionHandler = handler;
    return this;
  });

  readonly to = vi.fn((room: string) => {
    this.emitRooms.push(room);
    return this;
  });

  readonly emit = vi.fn((event: string, payload: unknown) => {
    this.emitted.push({
      rooms: [...this.emitRooms],
      event,
      payload,
    });
    this.emitRooms = [];
    return true;
  });

  connect(socket: FakeSocket): void {
    if (!this.connectionHandler) throw new Error("missing connection handler");
    this.connectionHandler(socket);
  }
}

class FakeSocket {
  readonly handlers = new Map<string, Handler>();
  readonly handshake = { auth: {}, headers: {} };
  readonly join = vi.fn();
  readonly leave = vi.fn();

  readonly on = vi.fn((event: string, handler: Handler) => {
    this.handlers.set(event, handler);
    return this;
  });

  emitRpc(request: unknown): Promise<RpcAck> {
    const handler = this.handlers.get("rpc");
    if (!handler) throw new Error("missing rpc handler");
    return new Promise((resolve) => {
      handler(request, resolve);
    });
  }
}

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

  it("answers a drained rpc bucket with rate_limited and a retry hint", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const bus = new EventBus();
      const registry = new CPRegistry(bus, null);
      const io = new FakeIo();
      const socket = new FakeSocket();
      registerSocketHandlers(io as never, { registry, bus, database: null });
      io.connect(socket);

      const acks: RpcAck[] = [];
      for (let i = 0; i < 101; i++) {
        acks.push(
          await socket.emitRpc({ method: "scenario.templates", params: {} }),
        );
      }

      expect(acks.slice(0, 100).every((a) => a.ok)).toBe(true);
      expect(acks[100]).toEqual({
        ok: false,
        error: expect.objectContaining({
          code: "rate_limited",
          retryAfterSeconds: 1,
        }),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a call past the in-flight cap with rate_limited", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const never = new Promise<never>(() => undefined);
    const facade = { loadConfig: vi.fn(() => never) };
    const io = new FakeIo();
    const socket = new FakeSocket();
    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      chargePointService: facade as never,
    });
    io.connect(socket);

    for (let i = 0; i < 64; i++) {
      void socket.emitRpc({ method: "config.get", params: {} });
    }
    const ack = await socket.emitRpc({ method: "config.get", params: {} });

    expect(ack).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "rate_limited" }),
    });
  });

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

  it("cp.create accepts a SOAP charge point without a callback URL when the daemon has a public base (#183)", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null, {
      soapPublicBaseUrl: "https://a1b2.ngrok-free.app",
    });
    const facade = {
      createChargePoint: vi.fn().mockResolvedValue(undefined),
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
      method: "cp.create",
      params: {
        cpId: "CP-1",
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        ocppVersion: "OCPP-1.6S",
      },
    });

    expect(ack.ok).toBe(true);
    expect(facade.createChargePoint).toHaveBeenCalledWith(
      expect.objectContaining({ cpId: "CP-1", ocppVersion: "OCPP-1.6S" }),
    );
    expect(
      facade.createChargePoint.mock.calls[0][0].soapCallbackUrl,
    ).toBeUndefined();
  });

  it.each([
    "*",
    "registry",
    "config",
    "scenario-definitions",
    "file-reload",
    "__library__",
  ])(
    "cp.create refuses the reserved subscription scope %s as a cpId",
    async (cpId) => {
      const bus = new EventBus();
      const registry = new CPRegistry(bus, null);
      const io = new FakeIo();
      const socket = new FakeSocket();
      registerSocketHandlers(io as never, { registry, bus, database: null });
      io.connect(socket);

      const ack = await socket.emitRpc({
        method: "cp.create",
        params: {
          cpId,
          wsUrl: "ws://127.0.0.1:1/ocpp",
          ocppVersion: "OCPP-1.6J",
        },
      });

      expect(ack).toEqual({
        ok: false,
        error: expect.objectContaining({
          code: "invalid_params",
          message: expect.stringContaining("reserved"),
        }),
      });
      expect(registry.has(cpId)).toBe(false);
    },
  );

  it("cp.create still refuses a SOAP charge point without a callback URL when there is no public base", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const facade = {
      createChargePoint: vi.fn().mockResolvedValue(undefined),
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
      method: "cp.create",
      params: {
        cpId: "CP-1",
        wsUrl: "http://127.0.0.1:8180/steve/services/CentralSystemService",
        ocppVersion: "OCPP-1.6S",
      },
    });

    expect(ack.ok).toBe(false);
    if (ack.ok) return;
    expect(ack.error).toMatchObject({ code: "invalid_params" });
    expect(facade.createChargePoint).not.toHaveBeenCalled();
  });

  it("server.info reports the SOAP public base the daemon derives callback URLs from (#183)", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, {
      registry,
      bus,
      database: null,
      serverInfo: {
        version: "1.2.3",
        soap: {
          publicBaseUrl: "https://a1b2.ngrok-free.app",
          path: "/ocpp/soap",
          tunnel: { provider: "ngrok", mode: "spawn" },
        },
      },
    });
    io.connect(socket);

    const ack = await socket.emitRpc({ method: "server.info", params: {} });
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    expect(ack.result).toEqual({
      version: "1.2.3",
      soap: {
        publicBaseUrl: "https://a1b2.ngrok-free.app",
        path: "/ocpp/soap",
        tunnel: { provider: "ngrok", mode: "spawn" },
      },
    });
  });

  it("server.info answers without a public base when the daemon has none", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const io = new FakeIo();
    const socket = new FakeSocket();

    registerSocketHandlers(io as never, { registry, bus, database: null });
    io.connect(socket);

    const ack = await socket.emitRpc({ method: "server.info", params: {} });
    expect(ack.ok).toBe(true);
    if (!ack.ok) return;
    expect(ack.result).toMatchObject({
      soap: { publicBaseUrl: null, path: "/ocpp/soap", tunnel: null },
    });
    expect(typeof (ack.result as { version: unknown }).version).toBe("string");
  });

  it("cp.list tolerates a CP snapshot with no config instead of failing the whole list", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const snapshotWithoutConfig = {
      ...chargePointSnapshot(),
      config: undefined,
    };
    const facade = {
      listChargePoints: vi.fn().mockResolvedValue([snapshotWithoutConfig]),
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

    const listAck = await socket.emitRpc({ method: "cp.list", params: {} });

    expect(listAck.ok).toBe(true);
    if (!listAck.ok) return;
    expect(listAck.result).toEqual([
      expect.objectContaining({ cpId: "cp-redact" }),
    ]);
  });

  /** Wires the handlers around a bare facade stub and connects one socket. */
  function connectFacade(
    facade: Record<string, unknown>,
    registry: unknown = new CPRegistry(new EventBus(), null),
  ): FakeSocket {
    const bus = new EventBus();
    const io = new FakeIo();
    const socket = new FakeSocket();
    registerSocketHandlers(io as never, {
      registry: registry as never,
      bus,
      database: null,
      chargePointService: facade as never,
    });
    io.connect(socket);
    return socket;
  }

  // #377: the status vocabularies are the domain's, held by the schema.
  it.each([
    [
      "diagnostics_status_notification",
      "sendDiagnosticsStatusNotification",
      "Finished",
    ],
    [
      "firmware_status_notification",
      "sendFirmwareStatusNotification",
      "Flashing",
    ],
    ["log_status_notification", "sendLogStatusNotification", "Done"],
  ])(
    "%s refuses a status outside the vocabulary with invalid_params",
    async (method, facadeMethod, status) => {
      const facade = { [facadeMethod]: vi.fn().mockResolvedValue(undefined) };
      const socket = connectFacade(facade);

      const ack = await socket.emitRpc({
        cpId: "cp-alpha",
        method,
        params: { status },
      });

      expect(ack).toMatchObject({
        ok: false,
        error: { code: "invalid_params" },
      });
      expect(facade[facadeMethod]).not.toHaveBeenCalled();
    },
  );

  // #382: the facade must not re-bound `data` more tightly than the schema,
  // which caps a string by its length, not by its JSON-encoded length.
  it.each([
    ["a string at the cap", "a".repeat(STR_64K_MAX)],
    ["a quote-heavy string under the cap", '"'.repeat(40_000)],
  ])("data_transfer accepts %s (#382)", async (_label, data) => {
    const facade = {
      sendDataTransfer: vi.fn().mockResolvedValue({ status: "Accepted" }),
    };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      cpId: "cp-alpha",
      method: "data_transfer",
      params: { vendorId: "VendorX", data },
    });

    expect(ack).toEqual({ ok: true, result: { status: "Accepted" } });
    expect(facade.sendDataTransfer).toHaveBeenCalledWith(
      "cp-alpha",
      "VendorX",
      undefined,
      data,
    );
  });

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

  // A registry that knows the given charge points (true: SOAP) and nothing else.
  const registryOf = (cps: Record<string, boolean>) => ({
    get: (cpId: string) =>
      cpId in cps ? { isSoapChargePoint: () => cps[cpId] } : undefined,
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

  it("data_transfer refuses a string past the cap with invalid_params (#382)", async () => {
    const facade = { sendDataTransfer: vi.fn() };
    const socket = connectFacade(facade);

    const ack = await socket.emitRpc({
      cpId: "cp-alpha",
      method: "data_transfer",
      params: { vendorId: "VendorX", data: "a".repeat(STR_64K_MAX + 1) },
    });

    expect(ack).toMatchObject({
      ok: false,
      error: { code: "invalid_params" },
    });
    expect(facade.sendDataTransfer).not.toHaveBeenCalled();
  });

  it("dispatches representative per-CP and global methods through the facade", async () => {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    const facade = {
      sendDiagnosticsStatusNotification: vi.fn().mockResolvedValue(undefined),
      setConnectorSocMeterSync: vi.fn().mockResolvedValue(undefined),
      getScenarioTemplates: vi.fn().mockResolvedValue([
        {
          id: "template-a",
          name: "Template A",
          description: "Template fixture",
        },
      ]),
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

    await expect(
      socket.emitRpc({
        cpId: "cp-alpha",
        method: "diagnostics_status_notification",
        params: { status: "Uploading" },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(facade.sendDiagnosticsStatusNotification).toHaveBeenCalledWith(
      "cp-alpha",
      "Uploading",
    );

    await expect(
      socket.emitRpc({
        cpId: "cp-alpha",
        method: "set_soc_meter_sync",
        params: { connector: 1, enabled: true },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(facade.setConnectorSocMeterSync).toHaveBeenCalledWith(
      "cp-alpha",
      1,
      true,
    );

    const templatesAck = await socket.emitRpc({
      method: "scenario.templates",
      params: {},
    });
    expect(templatesAck).toMatchObject({
      ok: true,
      result: [
        {
          id: "template-a",
          name: "Template A",
          description: "Template fixture",
        },
      ],
    });
    expect(facade.getScenarioTemplates).toHaveBeenCalledTimes(1);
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

  it("dispatches A1.1d CP commands through the jsonMode whitelist", async () => {
    const bus = new EventBus();
    const service = {
      sendDiagnosticsStatusNotification: vi.fn(),
      sendFirmwareStatusNotification: vi.fn(),
      sendSecurityEventNotification: vi.fn(),
      sendSignCertificate: vi.fn().mockResolvedValue(undefined),
      loadScenario: vi.fn().mockReturnValue("file-scenario"),
      loadScenarioTemplate: vi.fn().mockReturnValue("template-scenario"),
      runScenario: vi.fn(),
      // #314: `run_scenario_file` refuses an id that is already running before
      // it installs anything, so the double has to answer this.
      isScenarioRunning: vi.fn().mockReturnValue(false),
    };
    const registry = {
      get: vi.fn((cpId: string) => (cpId === "cp-alpha" ? service : undefined)),
    };
    const io = new FakeIo();
    const socket = new FakeSocket();
    const tmpDir = mkdtempSync(join(tmpdir(), "ocpp-rpc-scenario-"));
    const scenarioFile = join(tmpDir, "scenario.json");
    writeFileSync(
      scenarioFile,
      JSON.stringify({
        id: "from-file",
        name: "From file",
        targetType: "connector",
        targetId: 1,
        nodes: [],
        edges: [],
        createdAt: "2026-06-30T00:00:00.000Z",
        updatedAt: "2026-06-30T00:00:00.000Z",
      }),
    );

    try {
      registerSocketHandlers(io as never, {
        registry: registry as never,
        bus,
        database: null,
      });
      io.connect(socket);

      expect(
        await socket.emitRpc({
          cpId: "cp-alpha",
          method: "diagnostics_status_notification",
          params: { status: "Uploading" },
        }),
      ).toMatchObject({ ok: true });
      expect(service.sendDiagnosticsStatusNotification).toHaveBeenCalledWith(
        "Uploading",
      );

      expect(
        await socket.emitRpc({
          cpId: "cp-alpha",
          method: "firmware_status_notification",
          params: { status: "Downloaded" },
        }),
      ).toMatchObject({ ok: true });
      expect(service.sendFirmwareStatusNotification).toHaveBeenCalledWith(
        "Downloaded",
      );

      expect(
        await socket.emitRpc({
          cpId: "cp-alpha",
          method: "security_event_notification",
          params: { type: "SettingSystemTime", techInfo: "clock adjusted" },
        }),
      ).toMatchObject({ ok: true });
      expect(service.sendSecurityEventNotification).toHaveBeenCalledWith(
        "SettingSystemTime",
        "clock adjusted",
      );

      expect(
        await socket.emitRpc({
          cpId: "cp-alpha",
          method: "sign_certificate",
          params: { csr: "-----BEGIN CSR-----" },
        }),
      ).toMatchObject({ ok: true });
      expect(service.sendSignCertificate).toHaveBeenCalledWith(
        "-----BEGIN CSR-----",
      );

      expect(
        await socket.emitRpc({
          cpId: "cp-alpha",
          method: "run_scenario_file",
          params: { connector: 1, file: scenarioFile },
        }),
      ).toMatchObject({ ok: true, result: { scenarioId: "file-scenario" } });
      // #314: `run_scenario_file` suppresses the connector's auto-start gate so
      // the run it starts itself is the one the caller's options apply to.
      expect(service.loadScenario).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ id: "from-file" }),
        { autoStart: false },
      );
      expect(service.runScenario).toHaveBeenCalledWith(1, "file-scenario");

      expect(
        await socket.emitRpc({
          cpId: "cp-alpha",
          method: "run_scenario_template",
          params: {
            connector: 2,
            templateId: "essential-cp-behavior",
            evSettings: { maxChargingPowerKw: 3 },
          },
        }),
      ).toMatchObject({
        ok: true,
        result: { scenarioId: "template-scenario" },
      });
      expect(service.loadScenarioTemplate).toHaveBeenCalledWith(
        "essential-cp-behavior",
        2,
        { maxChargingPowerKw: 3 },
        // #318: the gate is kept out of the way; the explicit start below is
        // the run this RPC makes.
        { autoStart: false },
      );
      expect(service.runScenario).toHaveBeenCalledWith(2, "template-scenario");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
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
            id: "wait",
            type: "delay",
            position: { x: 0, y: 0 },
            data: { label: "Wait", delaySeconds: "not-a-number" },
          },
        ],
        edges: [],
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

function simulatorConfig(
  overrides: Partial<SimulatorConfigInput> = {},
): SimulatorConfigInput {
  return {
    wsURL: "ws://example.test/ocpp",
    ChargePointID: "cp-alpha",
    connectorNumber: 1,
    tagID: "TAG-1",
    ocppVersion: "OCPP-1.6J",
    basicAuthSettings: {
      enabled: true,
      username: "user",
      password: "secret",
    },
    autoMeterValueSetting: {
      enabled: false,
      interval: 30,
      value: 10,
    },
    Experimental: {
      ChargePointIDs: [{ ChargePointID: "cp-alpha", ConnectorNumber: 1 }],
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

function secretSimulatorConfig(): SimulatorConfigInput {
  return simulatorConfig({
    wsURL: "ws://config-user:wire-config-url-secret@example.test/ocpp",
    basicAuthSettings: {
      enabled: true,
      username: "user",
      password: "wire-config-secret",
    },
  });
}

function scenarioDefinition(id: string): ScenarioDefinition {
  return {
    id,
    name: `Scenario ${id}`,
    targetType: "connector",
    targetId: 1,
    nodes: [],
    edges: [],
    createdAt: "2026-06-30T00:00:00.000Z",
    updatedAt: "2026-06-30T00:00:01.000Z",
    enabled: true,
  };
}

function memoryScenarioRepository() {
  const rows = new Map<string, ScenarioDefinition[]>();
  const keyOf = (cpId: string, connectorId: number | null) =>
    `${cpId}\u0000${connectorId ?? "cp"}`;

  return {
    async load(cpId: string, connectorId: number | null) {
      return rows.get(keyOf(cpId, connectorId))?.[0] ?? null;
    },
    async save(
      cpId: string,
      connectorId: number | null,
      scenario: ScenarioDefinition,
    ) {
      const key = keyOf(cpId, connectorId);
      const existing = rows
        .get(key)
        ?.filter((stored) => stored.id !== scenario.id);
      rows.set(key, [scenario, ...(existing ?? [])]);
    },
    async delete(cpId: string, connectorId: number | null) {
      rows.delete(keyOf(cpId, connectorId));
    },
    async list(cpId: string) {
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(`${cpId}\u0000`))
        .flatMap(([, definitions]) => definitions);
    },
    listByConnector(cpId: string, connectorId: number | null) {
      return [...(rows.get(keyOf(cpId, connectorId)) ?? [])];
    },
    async replaceConnector(
      cpId: string,
      connectorId: number | null,
      scenarios: readonly ScenarioDefinition[],
    ) {
      rows.set(keyOf(cpId, connectorId), [...scenarios]);
    },
    deleteOne(cpId: string, connectorId: number | null, scenarioId: string) {
      const key = keyOf(cpId, connectorId);
      rows.set(
        key,
        (rows.get(key) ?? []).filter((scenario) => scenario.id !== scenarioId),
      );
    },
    subscribe() {
      return () => undefined;
    },
  };
}

function memoryConfigRepository(store: { value: SimulatorConfigInput | null }) {
  const listeners = new Set<(value: SimulatorConfigInput | null) => void>();
  return {
    async load() {
      return store.value;
    },
    async save(config: SimulatorConfigInput | null) {
      store.value = config;
      listeners.forEach((listener) => listener(config));
    },
    subscribe(handler: (config: SimulatorConfigInput | null) => void) {
      listeners.add(handler);
      void Promise.resolve(store.value).then(handler);
      return () => {
        listeners.delete(handler);
      };
    },
  };
}

function chargePointSnapshot() {
  return {
    id: "cp-redact",
    status: "Available",
    error: "",
    connectors: [],
    heartbeat: { intervalSeconds: 0, lastSentAt: null },
    config: {
      wsUrl: "ws://user:secret@example.test/ocpp",
      connectors: 1,
      vendor: "Vendor",
      model: "Model",
      basicAuth: { username: "user", password: "secret" },
      ocppVersion: "OCPP-1.6J",
      bootNotification: null,
    },
  };
}

function secretChargePointSnapshot(): ChargePointSnapshot {
  return {
    id: "cp-redact",
    status: "Available" as ChargePointSnapshot["status"],
    error: "",
    connectors: [],
    heartbeat: { intervalSeconds: 0, lastSentAt: null },
    config: {
      wsUrl: "ws://user:wire-url-secret@example.test/ocpp",
      centralSystemUrl:
        "https://central:wire-central-secret@central.example.test/ocpp",
      soapCallbackUrl:
        "https://soap:wire-soap-secret@cp.example.test/ocpp/soap",
      connectors: 1,
      vendor: "Vendor",
      model: "Model",
      basicAuth: { username: "user", password: "wire-basic-secret" },
      ocppVersion: "OCPP-1.6J",
      securityProfile: 3,
      cpoName: "Example CPO",
      tlsCaPath: "/safe/ca.pem",
      tlsCertPath: "/safe/cert.pem",
      tlsKeyPath: "/safe/key.pem",
      bootNotification: null,
      tls: {
        ca: "wire-tls-ca-material",
        cert: "wire-tls-cert-material",
        key: "wire-tls-key-material",
      },
      authorizationKey: "wire-authorization-key",
    } as ChargePointSnapshot["config"],
  };
}

const WIRE_SECRET_VALUES = [
  "wire-basic-secret",
  "wire-url-secret",
  "wire-central-secret",
  "wire-soap-secret",
  "wire-config-secret",
  "wire-config-url-secret",
  "wire-tls-ca-material",
  "wire-tls-cert-material",
  "wire-tls-key-material",
  "wire-authorization-key",
];

function expectNoWireSecrets(value: unknown): void {
  expect(secretValueHits(value)).toEqual([]);
  expect(passwordKeyHits(value)).toEqual([]);
}

function secretValueHits(value: unknown, path = "$"): string[] {
  if (typeof value === "string") {
    return WIRE_SECRET_VALUES.filter((secret) => value.includes(secret)).map(
      (secret) => `${path} contains ${secret}`,
    );
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      secretValueHits(item, `${path}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, nested]) => secretValueHits(nested, `${path}.${key}`),
    );
  }
  return [];
}

function passwordKeyHits(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      passwordKeyHits(item, `${path}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, nested]) => [
        ...(key === "password" ? [`${path}.${key}`] : []),
        ...passwordKeyHits(nested, `${path}.${key}`),
      ],
    );
  }
  return [];
}
