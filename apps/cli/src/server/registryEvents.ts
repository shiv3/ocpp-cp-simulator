import type { Server as SocketIoServer } from "socket.io";

import type { CLIChargePointService } from "../service";
import {
  eventEnvelopeSchema,
  eventToWire,
  redactSimulatorConfig,
  registryCpToWire,
  type EventKind,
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
  kindRoom,
  readRoom,
} from "./eventScopes";
import { REGISTER_EVENTS } from "../service/registerFollowers";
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
  const lastSentByCp = new Map<string, string>();
  const summaries = new StationSummaries(deps.registry, {
    heard: () => heard(io, "summaries", SUMMARIES_EVENTS_SCOPE),
    send: (changed) => emitSummaries(io, changed),
  });

  // Whoever wants the register events of a charge point, by its id or by "*",
  // hears its register move. Without one the station need not compute every
  // second when it passes.
  const followed = new Map<string, () => void>();
  const follow = (cpId: string): void => {
    const before = followed.get(cpId);
    followed.delete(cpId);
    const service = deps.registry.get(cpId);
    const wanted = REGISTER_EVENTS.filter((kind) => heard(io, kind, cpId, "*"));
    if (service && wanted.length > 0)
      followed.set(cpId, service.registers.follow(wanted));
    before?.();
  };
  const followRoom = (room: string): void => {
    const { scope, kind } = readRoom(room);
    if (kind && !REGISTER_EVENTS.some((event) => event === kind)) return;
    if (scope === "*") for (const cpId of deps.registry.list()) follow(cpId);
    else if (deps.registry.has(scope)) follow(scope);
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
      lastSentByCp.delete(event.cpId);
    } else {
      lastSentByCp.set(event.cpId, comparedPart(event.service));
    }
    emitRegistry(io, event.change, cp);
    summaries.touch(event.cpId);
  });

  const unsubscribeBus = deps.bus.subscribe("*", (env) => {
    emitCp(io, deps.registry, env);
    summaries.touch(env.cpId);
    maybeEmitUpdated(io, deps.registry, lastSentByCp, env.cpId);
  });

  return {
    emitReset() {
      lastSentByCp.clear();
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
      lastSentByCp.clear();
    },
  };
}

function maybeEmitUpdated(
  io: SocketIoServer,
  registry: CPRegistry,
  lastSentByCp: Map<string, string>,
  cpId: string,
): void {
  if (!heard(io, "registry", "registry", "*")) {
    // What was sent last says nothing to somebody who joins later.
    lastSentByCp.delete(cpId);
    return;
  }
  const service = registry.get(cpId);
  if (!service) {
    lastSentByCp.delete(cpId);
    return;
  }

  const next = comparedPart(service);
  if (lastSentByCp.get(cpId) === next) return;

  lastSentByCp.set(cpId, next);
  emitRegistry(io, "updated", cpForWire(cpId, service));
}

/** The rooms somebody is in who gets a `kind` event of these scopes. */
function roomsFor(
  io: SocketIoServer,
  kind: EventKind,
  scopes: readonly string[],
): string[] {
  const joined = io.of("/").adapter.rooms;
  return scopes
    .flatMap((scope) => [scope, kindRoom(scope, kind)])
    .filter((room) => joined.has(room));
}

/** Whether anybody would get a `kind` event of these scopes. */
function heard(
  io: SocketIoServer,
  kind: EventKind,
  ...scopes: string[]
): boolean {
  return roomsFor(io, kind, scopes).length > 0;
}

/** Send what `build` returns to whoever wants a `kind` event of these scopes.
 *  Nothing is built for nobody. */
function push(
  io: SocketIoServer,
  kind: EventKind,
  scopes: readonly string[],
  build: () => unknown,
): void {
  const rooms = roomsFor(io, kind, scopes);
  // Without a room Socket.IO would send it to every client.
  if (rooms.length === 0) return;
  io.to(rooms).emit("event", eventEnvelopeSchema.parse(build()));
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
  const scopes = [env.cpId, "*"];
  if (TRANSACTION_EVENTS.has(env.evt.event))
    scopes.push(TRANSACTIONS_EVENTS_SCOPE);
  push(io, env.evt.event, scopes, () => ({
    kind: "cp",
    cpId: env.cpId,
    evt: eventToWire(withStationView(registry, env)),
    // Only when the daemon runs with --event-seq: without it the key is absent.
    ...(env.seq === undefined ? {} : { seq: env.seq }),
  }));
}

function emitRegistry(
  io: SocketIoServer,
  change: "added" | "removed" | "updated" | "reset",
  cp?: FullCp,
): void {
  push(io, "registry", ["registry", "*"], () => ({
    kind: "registry",
    change,
    ...(cp ? { cp: registryCpToWire(cp) } : {}),
  }));
}

function emitSummaries(io: SocketIoServer, changed: StationSummary[]): void {
  push(io, "summaries", [SUMMARIES_EVENTS_SCOPE], () => ({
    kind: "summaries",
    changed,
  }));
}

function emitConfigChanged(
  io: SocketIoServer,
  config: SimulatorConfigInput | null,
): void {
  push(io, "config", ["config", "*"], () => ({
    kind: "config",
    event: "config-changed",
    config: config ? redactSimulatorConfig(config) : null,
  }));
}

function emitScenarioDefinitionsChanged(
  io: SocketIoServer,
  cpId: string,
  connectorId: number | null,
  definitions: readonly ScenarioDefinition[],
): void {
  push(io, "scenario-definitions", ["scenario-definitions", cpId, "*"], () => ({
    kind: "scenario-definitions",
    event: "scenario-definitions-changed",
    cpId,
    connectorId,
    definitions,
  }));
}

function emitFileReloaded(io: SocketIoServer, event: FileReloadEvent): void {
  // Delivered to the dedicated scope, to the affected charge point's room, and
  // to "*": an operator watching one charge point should see its files reload
  // without having to know the scope exists.
  push(io, "file-reload", ["file-reload", event.cpId, "*"], () => ({
    kind: "file-reload",
    event: "file-reloaded",
    target: event.target,
    path: event.path,
    cpId: event.cpId,
    connectorId: event.connectorId,
    scenarioId: event.scenarioId,
    outcome: event.outcome,
    error: event.error,
  }));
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

/**
 * What a registry `updated` is sent for: the status of the station and the
 * connectors it has with theirs. Read after every event of a station, so it
 * reads nothing else.
 */
function comparedPart({ chargePoint }: CLIChargePointService): string {
  const connectors = [...chargePoint.connectors.values()]
    .map((connector) => [connector.id, connector.status] as const)
    .sort(([a], [b]) => a - b);
  return JSON.stringify([chargePoint.status, connectors]);
}
