/* eslint-disable @typescript-eslint/no-explicit-any */
import { vi } from "vitest";

import {
  RpcFailure,
  type CpListItem,
  type EventEnvelope,
  type StatusWire,
  type SubscribeResult,
  type WireSimulatorConfig,
} from "@ocpp-cp-simulator/contracts/index";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";

import type { RemoteChargePointService } from "../RemoteChargePointService";

type Handler = (...args: any[]) => void;

export interface PendingAck {
  event: string;
  request: any;
  timeoutMs: number | null;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

export interface ExpectedRpcRequest {
  cpId?: string;
  method: string;
  params: Record<string, unknown>;
}

export interface RemoteReachCase {
  name: string;
  invoke: (service: RemoteChargePointService) => unknown;
  expected: ExpectedRpcRequest[];
  results: unknown[];
}

export const socketMockState = (() => {
  class MockSocket {
    connected = false;
    readonly handlers = new Map<string, Set<Handler>>();
    readonly managerHandlers = new Map<string, Set<Handler>>();
    readonly acks: PendingAck[] = [];
    private timeoutMs: number | null = null;

    readonly io = {
      on: vi.fn((event: string, handler: Handler) => {
        this.add(this.managerHandlers, event, handler);
        return this.io;
      }),
      off: vi.fn((event: string, handler: Handler) => {
        this.managerHandlers.get(event)?.delete(handler);
        return this.io;
      }),
    };

    readonly on = vi.fn((event: string, handler: Handler) => {
      this.add(this.handlers, event, handler);
      return this;
    });

    readonly off = vi.fn((event: string, handler: Handler) => {
      this.handlers.get(event)?.delete(handler);
      return this;
    });

    readonly timeout = vi.fn((timeoutMs: number) => {
      this.timeoutMs = timeoutMs;
      return this;
    });

    readonly emitWithAck = vi.fn((event: string, request: any) => {
      const timeoutMs = this.timeoutMs;
      this.timeoutMs = null;
      return new Promise((resolve, reject) => {
        this.acks.push({ event, request, timeoutMs, resolve, reject });
      });
    });

    readonly connect = vi.fn(() => {
      if (!this.connected) {
        this.connected = true;
        this.trigger("connect");
      }
      return this;
    });

    readonly disconnect = vi.fn(() => {
      if (this.connected) {
        this.connected = false;
        this.trigger("disconnect", "io client disconnect");
      }
      return this;
    });

    trigger(event: string, ...args: unknown[]): void {
      if (event === "connect") this.connected = true;
      if (event === "disconnect") this.connected = false;
      this.handlers.get(event)?.forEach((handler) => handler(...args));
    }

    triggerManager(event: string, ...args: unknown[]): void {
      this.managerHandlers.get(event)?.forEach((handler) => handler(...args));
    }

    serverEvent(envelope: EventEnvelope): void {
      this.trigger("event", envelope);
    }

    private add(
      map: Map<string, Set<Handler>>,
      event: string,
      handler: Handler,
    ): void {
      const handlers = map.get(event) ?? new Set<Handler>();
      handlers.add(handler);
      map.set(event, handlers);
    }
  }

  const sockets: MockSocket[] = [];
  const io = vi.fn(() => {
    const socket = new MockSocket();
    sockets.push(socket);
    return socket;
  });

  return { sockets, io };
})();

export function latestSocket() {
  const socket = socketMockState.sockets[socketMockState.sockets.length - 1];
  if (!socket) throw new Error("socket was not created");
  return socket;
}

export function nextAck(): PendingAck {
  const ack = latestSocket().acks.shift();
  if (!ack) throw new Error("missing pending ack");
  return ack;
}

export function flush(): Promise<void> {
  return Promise.resolve().then(() => undefined);
}

export function cpItem(cpId = "cp-1", status = "Available"): CpListItem {
  return {
    cpId,
    status,
    wsUrl: "ws://example.test/ocpp",
    connectors: 1,
    vendor: "Vendor",
    model: "Model",
    basicAuth: null,
    bootNotification: null,
  };
}

export function statusWire(cpId = "cp-1", status = "Available"): StatusWire {
  return {
    id: cpId,
    status,
    error: "",
    connectors: [],
    config: {
      wsUrl: "ws://example.test/ocpp",
      connectors: 1,
      vendor: "Vendor",
      model: "Model",
      basicAuth: null,
      bootNotification: null,
    },
  };
}

export function connectorWire(
  id = 1,
  overrides: Partial<StatusWire["connectors"][number]> = {},
): StatusWire["connectors"][number] {
  return {
    id,
    status: "Available",
    availability: "Operative",
    meterValue: 0,
    transactionId: null,
    soc: null,
    mode: "manual",
    autoResetToAvailable: true,
    autoMeterValueConfig: null,
    evSettings: null,
    chargingProfile: null,
    chargingProfiles: [],
    transactionStartTime: null,
    transactionTagId: null,
    transactionBatteryCapacityKwh: null,
    ...overrides,
  };
}

export function scenarioDefinition(id = "scenario-1"): ScenarioDefinition {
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

export function scenarioDefinitionsPayload(
  ...definitions: ScenarioDefinition[]
): Record<string, unknown>[] {
  return definitions as unknown as Record<string, unknown>[];
}

export function wireSimulatorConfig(
  cpId = "cp-1",
  username = "user",
): WireSimulatorConfig {
  return {
    wsURL: "ws://example.test/ocpp",
    ChargePointID: cpId,
    connectorNumber: 1,
    tagID: "TAG-1",
    ocppVersion: "OCPP-1.6J",
    basicAuthSettings: {
      enabled: true,
      username,
    },
    autoMeterValueSetting: {
      enabled: false,
      interval: 30,
      value: 10,
    },
    Experimental: null,
    BootNotification: null,
  };
}

export function autoMeterConfig(): AutoMeterValueConfig {
  return {
    enabled: true,
    curvePoints: [
      { time: 0, value: 0 },
      { time: 900, value: 18 },
    ],
    intervalSeconds: 30,
    autoCalculateInterval: false,
  };
}

export function evSettings() {
  return {
    modelName: "Test EV",
    batteryCapacityKwh: 64,
    maxChargingPowerKw: 90,
    initialSoc: 12,
    targetSoc: 88,
  };
}

export function subscribeResult(scope = "cp-1"): SubscribeResult {
  return {
    subscribed: [scope],
    snapshot: {
      cps: [cpItem("cp-1")],
      perCp: scope === "registry" ? {} : { "cp-1": statusWire("cp-1") },
    },
  };
}

export function isPromiseLike(value: unknown): value is Promise<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export function resetSocketMock(): void {
  socketMockState.sockets.splice(0);
  socketMockState.io.mockClear();
}
