import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("@socket.io/bun-engine", () => ({
  Server: class MockEngine {},
}));

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { registerSocketHandlers, setRpcRatePerSec } from "../socketServer";
import {
  RPC_RATE_PER_SEC,
  STR_64K_MAX,
} from "@ocpp-cp-simulator/contracts/index";
import {
  FakeIo,
  FakeSocket,
  type RpcAck,
  chargePointSnapshot,
  connectFacade,
} from "./socketRpcKit";

describe("socket.io rpc dispatch", () => {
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

  it("--rpc-rate-limit sets the size and the refill of the bucket", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      setRpcRatePerSec(3);
      const bus = new EventBus();
      const io = new FakeIo();
      const socket = new FakeSocket();
      registerSocketHandlers(io as never, {
        registry: new CPRegistry(bus, null),
        bus,
        database: null,
      });
      io.connect(socket);
      const call = async () =>
        (await socket.emitRpc({ method: "scenario.templates", params: {} })).ok;

      expect([await call(), await call(), await call(), await call()]).toEqual([
        true,
        true,
        true,
        false,
      ]);
      vi.setSystemTime(Date.now() + 1_000);
      expect([await call(), await call(), await call(), await call()]).toEqual([
        true,
        true,
        true,
        false,
      ]);
    } finally {
      setRpcRatePerSec(RPC_RATE_PER_SEC);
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
    // The process clock is reported live next to what the daemon was given.
    expect(ack.result).toEqual({
      version: "1.2.3",
      soap: {
        publicBaseUrl: "https://a1b2.ngrok-free.app",
        path: "/ocpp/soap",
        tunnel: { provider: "ngrok", mode: "spawn" },
      },
      clock: expect.objectContaining({ scale: 1 }),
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
        nodes: [
          {
            id: "start",
            type: "start",
            position: { x: 0, y: 0 },
            data: { label: "Start" },
          },
        ],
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
});
