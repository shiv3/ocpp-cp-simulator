import { EventEmitter } from "node:events";
import { expect, vi } from "vitest";

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { registerSocketHandlers } from "../socketServer";
import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import { type SimulatorConfigInput } from "@ocpp-cp-simulator/contracts/index";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";

export type Handler = (...args: unknown[]) => void;
export type RpcAck =
  { ok: true; result: unknown } | { ok: false; error: unknown };

export class FakeIo {
  connectionHandler: Handler | null = null;
  readonly emitted: Array<{
    rooms: string[];
    event: string;
    payload: unknown;
  }> = [];
  private emitRooms: string[] = [];

  readonly use = vi.fn(() => this);

  /** The rooms of the default namespace; nobody is in one. */
  private readonly namespace = {
    adapter: Object.assign(new EventEmitter(), {
      rooms: new Map<string, Set<string>>(),
    }),
  };
  readonly of = vi.fn(() => this.namespace);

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

export class FakeSocket {
  readonly handlers = new Map<string, Handler>();
  readonly handshake = { auth: {}, headers: {} };
  readonly join = vi.fn<(...args: unknown[]) => unknown>();
  readonly leave = vi.fn<(...args: unknown[]) => unknown>();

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

/** Wires the handlers around a bare facade stub and connects one socket. */
export function connectFacade(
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

// A registry that knows the given charge points (true: SOAP) and nothing else.
export const registryOf = (cps: Record<string, boolean>) => ({
  get: (cpId: string) =>
    cpId in cps ? { isSoapChargePoint: () => cps[cpId] } : undefined,
});

export function simulatorConfig(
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

export function secretSimulatorConfig(): SimulatorConfigInput {
  return simulatorConfig({
    wsURL: "ws://config-user:wire-config-url-secret@example.test/ocpp",
    basicAuthSettings: {
      enabled: true,
      username: "user",
      password: "wire-config-secret",
    },
  });
}

export function scenarioDefinition(id: string): ScenarioDefinition {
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

export function memoryScenarioRepository() {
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

export function memoryConfigRepository(store: {
  value: SimulatorConfigInput | null;
}) {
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

export function chargePointSnapshot() {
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

export function secretChargePointSnapshot(): ChargePointSnapshot {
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

export const WIRE_SECRET_VALUES = [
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

export function expectNoWireSecrets(value: unknown): void {
  expect(secretValueHits(value)).toEqual([]);
  expect(passwordKeyHits(value)).toEqual([]);
}

export function secretValueHits(value: unknown, path = "$"): string[] {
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

export function passwordKeyHits(value: unknown, path = "$"): string[] {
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
