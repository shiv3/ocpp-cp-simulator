import type { BlueprintRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BlueprintRepository";
import type { FleetTemplateRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/FleetTemplateRepository";
import type { Server as BunServer } from "bun";
import { createServer as createNetServer } from "node:net";
import {
  io as createSocketClient,
  type ManagerOptions,
  type Socket,
  type SocketOptions,
} from "socket.io-client";

import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import { SqliteConnectorSettingsRepository } from "@ocpp-cp-simulator/client/sqlite/SqliteConnectorSettingsRepository";
import type { BehaviorLibrary } from "../../behavior/BehaviorLibrary";
import { CPRegistry } from "../CPRegistry";
import { FileReloadManager } from "../FileReloadManager";
import { FileWatcher, type WatchFactory } from "../FileWatcher";
import { EventBus } from "../eventBus";
import { createHttpHandlers, type CorsPolicy } from "../httpServer";
import { createLifecycle } from "../lifecycle";
import { RegistryChargePointService } from "../RegistryChargePointService";
import {
  attachSocketIo,
  createSocketConfigRepository,
  isSocketIoPath,
  SOCKET_IO_PATH,
  type SocketIoAttachment,
} from "../socketServer";
import { tcpPort } from "@ocpp-cp-simulator/core/test/bunServe";
import type { Principal } from "../authz";
import { buildServerInfo } from "../serverInfo";
import { DEFAULT_SOAP_PATH } from "../../soapPath";

export interface TestServerOptions {
  /** `--event-seq`: the bus stamps `seq`, `server.info.eventSeq` is true. */
  readonly eventSeq?: boolean;
  readonly host?: string;
  readonly port?: number;
  readonly cors?: CorsPolicy;
  readonly database?: Database | null;
  readonly healthPath?: string;
  readonly staticDir?: string | null;
  readonly webConsoleBasicAuth?: {
    readonly username: string;
    readonly password: string;
  } | null;
  readonly insecureTlsKeyPerms?: boolean;
  /** #979: the principal callers act as; absent → today's full-access one. */
  readonly principal?: Principal;
  /** The wait of an opt-in `stopTransactions` on `cp.delete` / `disconnect`
   *  (`--shutdown-wait-ms`). Default 5000. */
  readonly stopTransactionsWaitMs?: number;
  /** Behaviors loaded as `--behavior` would (the library charge points select from). */
  readonly behaviors?: BehaviorLibrary;
  /** Blueprints, e.g. a repository holding `--blueprint` file ones (#331). */
  readonly blueprints?: BlueprintRepository;
  /** Fleet templates, e.g. file-provided ones that skip `fleet.template.save`'s checks (#445). */
  readonly fleetTemplates?: FleetTemplateRepository;
  /**
   * Run this test daemon as if it had been started with `--watch` (#314).
   * `debounceMs` is exposed so a test does not have to sleep for the
   * production 200 ms trailing debounce on every save.
   */
  /** Mirror the daemon's two-step restore: rebuild the fleet without dialling,
   *  restore the watches, and leave the dial to `TestServer.connectRestored`
   *  (#314). */
  readonly deferRestoredConnect?: boolean;
  readonly watch?:
    | {
        readonly debounceMs?: number;
        /** Injected so a test does not depend on the host's `fs.watch`. */
        readonly watchFactory?: WatchFactory;
      }
    | boolean;
}

export interface TestServer {
  readonly bus: EventBus;
  readonly registry: CPRegistry;
  readonly server: BunServer<Record<string, unknown>>;
  readonly socketIo: SocketIoAttachment;
  readonly url: string;
  readonly port: number;
  readonly restored: ReadonlyArray<string>;
  /** Non-null only when `watch` was requested. */
  readonly fileReload: FileReloadManager | null;
  /** Dial the charge points the restore rebuilt. A no-op unless the server was
   *  started with `deferRestoredConnect`. */
  readonly connectRestored: () => void;
  close(): Promise<void>;
}

export type TestClientOptions = Partial<ManagerOptions & SocketOptions>;

export async function startTestServer(
  options: TestServerOptions = {},
): Promise<TestServer> {
  const host = options.host ?? "127.0.0.1";
  const bus = new EventBus({ seq: options.eventSeq === true });
  const database = options.database ?? null;
  const registry = new CPRegistry(bus, database, {
    allowInsecureTlsKeyPerms: options.insecureTlsKeyPerms ?? false,
    ...(options.behaviors ? { behaviors: options.behaviors } : {}),
  });
  const configRepository = createSocketConfigRepository(database);
  // #495: the registry's, as in `startServer`.
  const scenarioRepository = registry.scenarioDefinitions;
  const connectorSettingsRepository = new SqliteConnectorSettingsRepository(
    database,
  );
  const chargePointService = new RegistryChargePointService(registry, {
    database,
    configRepository,
    scenarioRepository,
    connectorSettingsRepository,
    stopTransactionsWaitMs: options.stopTransactionsWaitMs,
  });
  const watchOptions =
    options.watch === true
      ? {}
      : options.watch === false
        ? null
        : options.watch;
  // Constructed and subscribed BEFORE the restore, exactly as `startServer`
  // does it (#314). The restore re-creates charge points one at a time and each
  // fires its own `onInitChange`, so a harness that built the reloader
  // afterwards would only ever exercise a single sync over the whole fleet —
  // and would not reproduce what the daemon does at boot.
  const fileReload = watchOptions
    ? new FileReloadManager(registry, {
        watcher: new FileWatcher({
          debounceMs: watchOptions.debounceMs ?? 20,
          watchFactory: watchOptions.watchFactory,
        }),
        database,
      })
    : null;
  if (fileReload) {
    registry.onInitChange(() => fileReload.syncFromRegistry());
  }
  // Straight to the registry, the way `startServer` does it: the dial is
  // deferred so the watches can go back on before a restored charge point's
  // connect-triggered scenarios can start (#314).
  const restored = registry.restoreFromDatabase(
    options.deferRestoredConnect ? { connect: false } : {},
  );
  fileReload?.syncFromRegistry();
  fileReload?.restoreScenarioWatches();
  let lifecycle: ReturnType<typeof createLifecycle> | null = null;
  const socketIo = attachSocketIo({
    registry,
    bus,
    database,
    configRepository,
    scenarioRepository,
    connectorSettingsRepository,
    chargePointService,
    fileReload,
    ...(options.blueprints ? { blueprints: options.blueprints } : {}),
    ...(options.fleetTemplates
      ? { fleetTemplates: options.fleetTemplates }
      : {}),
    webConsoleBasicAuth: options.webConsoleBasicAuth ?? null,
    ...(options.eventSeq
      ? {
          serverInfo: buildServerInfo({
            soapPublicBaseUrl: null,
            soapPath: DEFAULT_SOAP_PATH,
            tunnel: null,
            eventSeq: true,
          }),
        }
      : {}),
    ...(options.principal ? { principal: options.principal } : {}),
    requestShutdown: () => {
      lifecycle?.requestShutdown();
    },
  });
  fileReload?.setSink((event) =>
    socketIo.registryEvents?.emitFileReloaded(event),
  );
  // #314: a reloaded scenario is a definition change like any other, and the
  // console listens on the `scenario-definitions` scope, not on `file-reload`.
  fileReload?.setScenarioDefinitionsSink((cpId, connectorId, definitions) =>
    socketIo.registryEvents?.emitScenarioDefinitionsChanged(
      cpId,
      connectorId,
      definitions,
    ),
  );
  lifecycle = createLifecycle({
    pidPath: null,
    registry,
    onShutdownStart: () => {
      fileReload?.close();
      void socketIo.close();
    },
  });
  const handlers = createHttpHandlers({
    registry,
    bus,
    lifecycle,
    cors: options.cors ?? { kind: "any" },
    database,
    healthPath: options.healthPath ?? "/v1/healthz",
    staticDir: options.staticDir ?? null,
    webConsoleBasicAuth: options.webConsoleBasicAuth ?? null,
    socketIo: {
      matches: isSocketIoPath,
      handleRequest: socketIo.handleRequest,
    },
  });

  const port =
    options.port && options.port > 0
      ? options.port
      : await pickEphemeralPort(host);
  const server = Bun.serve({
    hostname: host,
    port,
    fetch: handlers.fetch,
    idleTimeout: socketIo.idleTimeout,
    websocket: socketIo.websocket,
  });
  const url = `http://${host}:${server.port}`;
  let closed = false;

  return {
    bus,
    registry,
    server,
    socketIo,
    url,
    port: tcpPort(server),
    restored,
    fileReload,
    connectRestored: () => registry.connectRestored(restored),
    async close() {
      if (closed) return;
      closed = true;
      fileReload?.close();
      await closeSocketIo(socketIo);
      server.stop(true);
      registry.shutdownAll();
    },
  };
}

export function createTestClient(
  target: TestServer | string,
  options: TestClientOptions = {},
): Socket {
  const url = typeof target === "string" ? target : target.url;
  return createSocketClient(url, {
    path: SOCKET_IO_PATH,
    reconnection: false,
    timeout: 2_000,
    ...options,
  });
}

export async function connectTestClient(
  target: TestServer | string,
  options: TestClientOptions = {},
): Promise<Socket> {
  const socket = createTestClient(target, options);
  try {
    await waitForSocketEvent(socket, "connect", 2_000);
    return socket;
  } catch (err) {
    socket.disconnect();
    throw err;
  }
}

export function waitForSocketEvent(
  socket: Socket,
  event: string,
  timeoutMs = 2_000,
): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(`socket event "${event}" timed out after ${timeoutMs}ms`),
      );
    }, timeoutMs);
    const onEvent = (...args: unknown[]) => {
      cleanup();
      resolve(args);
    };
    const onError = (err: unknown) => {
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off(event, onEvent);
      socket.off("connect_error", onError);
    };
    socket.once(event, onEvent);
    if (event !== "connect_error") {
      socket.once("connect_error", onError);
    }
  });
}

function closeSocketIo(socketIo: SocketIoAttachment): Promise<void> {
  return Promise.race([
    socketIo.close(),
    new Promise<void>((resolve) => setTimeout(resolve, 500)),
  ]);
}

function pickEphemeralPort(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.on("error", reject);
    probe.listen(0, host, () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close();
        reject(new Error("failed to allocate an ephemeral TCP port"));
        return;
      }
      const port = address.port;
      probe.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(port);
      });
    });
  });
}
