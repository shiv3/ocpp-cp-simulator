import type { Server as SocketIoServer } from "socket.io";

import type { CLIChargePointService } from "../service";
import {
  eventEnvelopeSchema,
  eventToWire,
  redactSimulatorConfig,
  registryCpToWire,
  statusToWire,
  type SimulatorConfigInput,
  type StationSummary,
} from "@ocpp-cp-simulator/contracts/index";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { importPowerW } from "@ocpp-cp-simulator/core/cp/domain/connector/metering";
import { realClock } from "@ocpp-cp-simulator/core/cp/shared/clock";
import { processClock } from "../timeScale";
import {
  SUMMARIES_EVENTS_SCOPE,
  TRANSACTIONS_EVENTS_SCOPE,
} from "./eventScopes";
import type { FileReloadEvent } from "./FileReloadManager";
import type { CPRegistry } from "./CPRegistry";
import type { EventBus, EventEnvelope as BusEventEnvelope } from "./eventBus";
import { StationSummaries } from "./stationSummaries";

type FullCp = Parameters<typeof registryCpToWire>[0];

export interface RegistryEventBridge {
  emitReset(): void;
  emitConfigChanged(config: SimulatorConfigInput | null): void;
  emitScenarioDefinitionsChanged(
    cpId: string,
    connectorId: number | null,
    definitions: readonly ScenarioDefinition[],
  ): void;
  emitFileReloaded(event: FileReloadEvent): void;
  /** Every station's summary, for a client that joins the scope now. */
  summariesSnapshot(): StationSummary[];
  close(): void;
}

export function createRegistryEventBridge(
  io: SocketIoServer,
  deps: { registry: CPRegistry; bus: EventBus },
): RegistryEventBridge {
  const lastSummaryByCp = new Map<string, string>();
  const summaries = new StationSummaries(deps.registry, {
    heard: () => heard(io, SUMMARIES_EVENTS_SCOPE),
    send: (changed) => emitSummaries(io, changed),
  });

  // Whoever is in a charge point's room, or in "*", hears its register move.
  // Without one the station need not compute every second when it passes.
  const followed = new Map<string, () => void>();
  const follow = (cpId: string): void => {
    followed.get(cpId)?.();
    followed.delete(cpId);
    const service = deps.registry.get(cpId);
    if (!service || !heard(io, cpId, "*")) return;
    followed.set(cpId, service.registers.follow());
  };
  const followRoom = (room: string): void => {
    if (room === "*") for (const cpId of deps.registry.list()) follow(cpId);
    else if (deps.registry.has(room)) follow(room);
  };
  const { adapter } = io.of("/");
  adapter.on("create-room", followRoom);
  adapter.on("delete-room", followRoom);

  const summarise = (cpId: string, { registers }: CLIChargePointService) => {
    registers.onMoved = () => summaries.moved(cpId);
  };
  for (const cpId of deps.registry.list()) {
    const service = deps.registry.get(cpId);
    if (service) summarise(cpId, service);
  }

  const unsubscribeRegistry = deps.registry.onRegistryMembership((event) => {
    const cp = cpForWire(event.cpId, event.service);
    follow(event.cpId);
    summarise(event.cpId, event.service);
    if (event.change === "removed") {
      lastSummaryByCp.delete(event.cpId);
    } else {
      lastSummaryByCp.set(event.cpId, summaryJson(event.service.getStatus()));
    }
    emitRegistry(io, event.change, cp);
    summaries.touch(event.cpId);
  });

  const unsubscribeBus = deps.bus.subscribe("*", (env) => {
    emitCp(io, deps.registry, env);
    summaries.touch(env.cpId);
    maybeEmitUpdated(io, deps.registry, lastSummaryByCp, env.cpId);
  });

  return {
    emitReset() {
      lastSummaryByCp.clear();
      emitRegistry(io, "reset");
    },
    emitConfigChanged(config) {
      emitConfigChanged(io, config);
    },
    emitScenarioDefinitionsChanged(cpId, connectorId, definitions) {
      emitScenarioDefinitionsChanged(io, cpId, connectorId, definitions);
    },
    emitFileReloaded(event) {
      emitFileReloaded(io, event);
    },
    summariesSnapshot: () => summaries.snapshot(),
    close() {
      adapter.off("create-room", followRoom);
      adapter.off("delete-room", followRoom);
      for (const unfollow of followed.values()) unfollow();
      followed.clear();
      summaries.close();
      unsubscribeBus();
      unsubscribeRegistry();
      lastSummaryByCp.clear();
    },
  };
}

function maybeEmitUpdated(
  io: SocketIoServer,
  registry: CPRegistry,
  lastSummaryByCp: Map<string, string>,
  cpId: string,
): void {
  if (!heard(io, "registry", "*")) {
    // What was sent last says nothing to somebody who joins later.
    lastSummaryByCp.delete(cpId);
    return;
  }
  const service = registry.get(cpId);
  if (!service) {
    lastSummaryByCp.delete(cpId);
    return;
  }

  const next = summaryJson(service.getStatus());
  if (lastSummaryByCp.get(cpId) === next) return;

  lastSummaryByCp.set(cpId, next);
  emitRegistry(io, "updated", cpForWire(cpId, service));
}

/** Whether anybody would get an event sent to these rooms. */
function heard(io: SocketIoServer, ...rooms: string[]): boolean {
  const joined = io.of("/").adapter.rooms;
  return rooms.some((room) => joined.has(room));
}

const TRANSACTION_EVENTS: ReadonlySet<string> = new Set([
  "transaction_started",
  "transaction_stopped",
]);

/** Events that carry the connector's power (`powerW`) on this wire. */
const POWER_EVENTS: ReadonlySet<string> = new Set([
  "meter_value",
  "connector_status",
]);

/**
 * `evt` as a console needs it: with the connector's power at this instant, and
 * the stations' time when that is not the platform's. Both are read here, once
 * somebody listens, and only for this wire: JSON Lines output is unchanged.
 */
function withStationView(
  registry: CPRegistry,
  env: BusEventEnvelope,
): Parameters<typeof eventToWire>[0] {
  const { evt } = env;
  const clock = processClock();
  const timestamp =
    clock === realClock
      ? {}
      : { timestamp: new Date(clock.now()).toISOString() };
  if (!POWER_EVENTS.has(evt.event)) return { ...evt, ...timestamp };
  const data = evt.data as { connectorId: number };
  const connector = registry
    .get(env.cpId)
    ?.chargePoint.getConnector(data.connectorId);
  return {
    event: evt.event,
    data: connector ? { ...data, powerW: importPowerW(connector) } : data,
    ...timestamp,
  };
}

function emitCp(
  io: SocketIoServer,
  registry: CPRegistry,
  env: BusEventEnvelope,
): void {
  const rooms = [env.cpId, "*"];
  if (TRANSACTION_EVENTS.has(env.evt.event))
    rooms.push(TRANSACTIONS_EVENTS_SCOPE);
  if (!heard(io, ...rooms)) return;
  const envelope = eventEnvelopeSchema.parse({
    kind: "cp",
    cpId: env.cpId,
    evt: eventToWire(withStationView(registry, env)),
    // Only when the daemon runs with --event-seq: without it the key is absent.
    ...(env.seq === undefined ? {} : { seq: env.seq }),
  });
  io.to(rooms).emit("event", envelope);
}

function emitRegistry(
  io: SocketIoServer,
  change: "added" | "removed" | "updated" | "reset",
  cp?: FullCp,
): void {
  const envelope = eventEnvelopeSchema.parse({
    kind: "registry",
    change,
    ...(cp ? { cp: registryCpToWire(cp) } : {}),
  });
  io.to("registry").to("*").emit("event", envelope);
}

function emitSummaries(io: SocketIoServer, changed: StationSummary[]): void {
  const envelope = eventEnvelopeSchema.parse({ kind: "summaries", changed });
  io.to(SUMMARIES_EVENTS_SCOPE).emit("event", envelope);
}

function emitConfigChanged(
  io: SocketIoServer,
  config: SimulatorConfigInput | null,
): void {
  const envelope = eventEnvelopeSchema.parse({
    kind: "config",
    event: "config-changed",
    config: config ? redactSimulatorConfig(config) : null,
  });
  io.to("config").to("*").emit("event", envelope);
}

function emitScenarioDefinitionsChanged(
  io: SocketIoServer,
  cpId: string,
  connectorId: number | null,
  definitions: readonly ScenarioDefinition[],
): void {
  const envelope = eventEnvelopeSchema.parse({
    kind: "scenario-definitions",
    event: "scenario-definitions-changed",
    cpId,
    connectorId,
    definitions,
  });
  io.to("scenario-definitions").to(cpId).to("*").emit("event", envelope);
}

function emitFileReloaded(io: SocketIoServer, event: FileReloadEvent): void {
  const envelope = eventEnvelopeSchema.parse({
    kind: "file-reload",
    event: "file-reloaded",
    target: event.target,
    path: event.path,
    cpId: event.cpId,
    connectorId: event.connectorId,
    scenarioId: event.scenarioId,
    outcome: event.outcome,
    error: event.error,
  });
  // Delivered to the dedicated scope, to the affected charge point's room, and
  // to "*": an operator watching one charge point should see its files reload
  // without having to know the scope exists.
  io.to("file-reload").to(event.cpId).to("*").emit("event", envelope);
}

function cpForWire(cpId: string, service: CLIChargePointService): FullCp {
  const status = service.getStatus();
  const init = service.getInit();
  return {
    id: cpId,
    status: status.status,
    config: status.config ?? {
      wsUrl: init.wsUrl,
      centralSystemUrl: init.centralSystemUrl,
      soapCallbackUrl: init.soapCallbackUrl,
      soapPath: init.soapPath,
      connectors: init.connectors,
      vendor: init.vendor,
      model: init.model,
      basicAuth: init.basicAuth,
      ocppVersion: init.ocppVersion,
      ocppIdentity: init.ocppIdentity,
      bootNotification: init.bootNotification ?? null,
      labels: init.labels,
      ...(init.behaviors === undefined
        ? {}
        : { behaviors: [...init.behaviors] }),
    },
  };
}

function summaryJson(
  status: ReturnType<CLIChargePointService["getStatus"]>,
): string {
  const wire = statusToWire(status);
  const connectors = wire.connectors
    .map((connector) => ({
      id: connector.id,
      status: connector.status,
    }))
    .sort((a, b) => a.id - b.id);

  return JSON.stringify({
    status: wire.status,
    connectorCount: connectors.length,
    connectors,
  });
}
