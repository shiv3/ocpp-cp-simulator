import type * as fsTypes from "fs";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Socket } from "socket.io-client";

import type { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import {
  startMockCsms,
  type MockCsms,
  type OcppFrame,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";
import type { WatchFactory } from "../../FileWatcher";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "../socketHarness";

/**
 * A hand-driven stand-in for `fs.watch`.
 *
 * The files below are real and are really re-read; only the *notification* is
 * synthetic. Real watch events are asynchronous, coalesced differently per
 * platform, and absent entirely on a host that has run out of kqueue
 * descriptors — which would make this suite report on the machine instead of on
 * the reload rules it exists to pin down. `FileWatcher`'s own suite covers the
 * watching itself.
 */
export class TestWatchBackend {
  private readonly listeners = new Map<
    string,
    Set<(eventType: string, filename: string | null) => void>
  >();

  /** Called as a directory watch is established. Lets a test write to a file
   *  in the window between the caller loading it and the watch starting. */
  onWatch: ((directory: string) => void) | null = null;

  readonly factory: WatchFactory = (directory, listener) => {
    this.onWatch?.(directory);
    let set = this.listeners.get(directory);
    if (!set) {
      set = new Set();
      this.listeners.set(directory, set);
    }
    set.add(listener);
    const handle = {
      on: () => handle,
      close: () => {
        set?.delete(listener);
      },
    };
    return handle as unknown as fsTypes.FSWatcher;
  };

  /** Write the file and tell whoever is watching its directory. */
  save(filePath: string, contents: string): void {
    fs.writeFileSync(filePath, contents);
    const listeners = this.listeners.get(path.dirname(filePath));
    if (!listeners) return;
    for (const listener of [...listeners]) {
      listener("change", path.basename(filePath));
    }
  }

  /** Deliver a raw event, the way a platform would — used to model an event
   *  naming something other than the tracked file. */
  notify(directory: string, eventType: string, filename: string): void {
    for (const listener of [...(this.listeners.get(directory) ?? [])]) {
      listener(eventType, filename);
    }
  }

  watchedDirectories(): string[] {
    return [...this.listeners]
      .filter(([, set]) => set.size > 0)
      .map(([dir]) => dir);
  }
}

/**
 * A CSMS that accepts everything.
 *
 * The mid-transaction rule cannot be tested against a disconnected charge
 * point: a local start is gated on Authorize.conf, so without a CSMS no
 * transaction ever opens and a "deferred while charging" assertion would pass
 * for the wrong reason. This answers every CALL so a real session can be opened
 * and closed.
 */
export function startAcceptingCsms(): { csms: MockCsms; stop: () => void } {
  const csms = startMockCsms();
  const answered = new Set<string>();
  let nextTransactionId = 1_000;
  const timer = setInterval(() => {
    for (const frame of csms.received as OcppFrame[]) {
      if (!Array.isArray(frame) || frame[0] !== 2) continue;
      const messageId = frame[1] as string;
      if (answered.has(messageId)) continue;
      answered.add(messageId);
      csms.replyCallResult(
        messageId,
        resultFor(frame[2] as string, ++nextTransactionId),
      );
    }
  }, 5);
  return { csms, stop: () => clearInterval(timer) };
}

export function resultFor(action: string, transactionId: number): unknown {
  switch (action) {
    case "BootNotification":
      return {
        status: "Accepted",
        currentTime: new Date().toISOString(),
        interval: 300,
      };
    case "Authorize":
      return { idTagInfo: { status: "Accepted" } };
    case "StartTransaction":
      return { transactionId, idTagInfo: { status: "Accepted" } };
    case "StopTransaction":
      return { idTagInfo: { status: "Accepted" } };
    default:
      return {};
  }
}

export const servers: TestServer[] = [];
export const sockets: Socket[] = [];
export const dirs: string[] = [];
export const databases: BunSqliteDatabase[] = [];
export const csmsList: Array<{ csms: MockCsms; stop: () => void }> = [];

export async function cleanup(): Promise<void> {
  while (sockets.length > 0) sockets.pop()?.disconnect();
  while (servers.length > 0) await servers.pop()?.close();
  while (csmsList.length > 0) {
    const entry = csmsList.pop();
    entry?.stop();
    await entry?.csms.stop();
  }
  while (databases.length > 0) databases.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function csmsUrl(): string {
  const entry = startAcceptingCsms();
  csmsList.push(entry);
  return entry.csms.url;
}

export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "filereload-"));
  dirs.push(dir);
  return dir;
}

export function writeFile(dir: string, name: string, contents: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
}

export async function startWatchingServer(
  backend: TestWatchBackend,
  // `Database`, not the concrete adapter: one test substitutes a wrapper that
  // fails a write once, which is the only way to exercise a *transient* store
  // failure (#314).
  database: Database | null = null,
): Promise<TestServer> {
  const server = await startTestServer({
    database,
    watch: { debounceMs: 5, watchFactory: backend.factory },
  });
  servers.push(server);
  return server;
}

export async function openClient(server: TestServer): Promise<Socket> {
  const socket = await connectTestClient(server);
  sockets.push(socket);
  return socket;
}

export function rpc(
  socket: Socket,
  method: string,
  params: Record<string, unknown> = {},
  cpId?: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${method} timed out`)),
      5_000,
    );
    socket.emit(
      "rpc",
      {
        id: `${method}-${Math.random()}`,
        method,
        params,
        ...(cpId ? { cpId } : {}),
      },
      (ack: { ok?: boolean; result?: unknown; error?: unknown }) => {
        clearTimeout(timer);
        if (ack?.ok === false) {
          reject(new Error(`${method} failed: ${JSON.stringify(ack.error)}`));
          return;
        }
        resolve((ack?.result ?? {}) as Record<string, unknown>);
      },
    );
  });
}

export interface ReloadEvent {
  readonly kind: string;
  readonly target?: string;
  readonly outcome?: string;
  readonly cpId?: string;
  readonly scenarioId?: string;
  readonly error?: string | null;
}

export function collectReloadEvents(socket: Socket): ReloadEvent[] {
  const seen: ReloadEvent[] = [];
  socket.on("event", (envelope: ReloadEvent) => {
    if (envelope?.kind === "file-reload") seen.push(envelope);
  });
  return seen;
}

export async function waitFor(
  predicate: () => boolean,
  what: string,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * Create a charge point over the control plane, against its own accepting CSMS,
 * and wait until its boot gate is open.
 *
 * One CSMS per charge point: the mock replies on the most recent connection, so
 * two charge points sharing one would have their answers crossed.
 */
export async function createConnectedCp(
  server: TestServer,
  socket: Socket,
  cpId: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await rpc(socket, "cp.create", {
    cpId,
    wsUrl: csmsUrl(),
    connectors: 1,
    autoConnect: true,
    ...extra,
  });
  const service = server.registry.get(cpId);
  if (!service) throw new Error(`${cpId} was not registered`);
  await service.waitForBootAccepted(1);
}

/** Open a session and report the tag the charge point presented. */
export async function openSession(
  server: TestServer,
  cpId: string,
  tagId?: string,
): Promise<string | null> {
  const service = server.registry.get(cpId);
  if (!service) throw new Error(`${cpId} is not registered`);
  // As the control-plane facade does: a missing tag comes from the pool.
  service.startTransaction(1, service.resolveIdTag(tagId, 1));
  await waitFor(
    () => service.hasOpenTransaction(1),
    `a transaction to open on ${cpId}`,
  );
  return (
    service.getStatus().connectors.find((c) => c.id === 1)?.transactionTagId ??
    null
  );
}

export async function closeSession(
  server: TestServer,
  cpId: string,
): Promise<void> {
  const service = server.registry.get(cpId);
  if (!service) throw new Error(`${cpId} is not registered`);
  service.stopTransaction(1);
  await waitFor(
    () => !service.hasOpenTransaction(1),
    `the transaction on ${cpId} to close`,
  );
}

/** The tag the next session would present, leaving nothing open behind. */
export async function drawnTag(
  server: TestServer,
  cpId: string,
): Promise<string | null> {
  const tag = await openSession(server, cpId);
  await closeSession(server, cpId);
  return tag;
}

export function scenario(id: string, delayMs: number): string {
  return JSON.stringify({
    id,
    name: id,
    targetType: "connector",
    targetId: 1,
    nodes: [
      {
        id: "n1",
        type: "delay",
        position: { x: 0, y: 0 },
        data: { duration: delayMs },
      },
    ],
    edges: [],
  });
}

/**
 * A scenario that actually runs: a `start` node walking into a single `delay`.
 *
 * `scenario()` above has no start node, so `runScenario` would fail before the
 * first step — enough to load, not enough to test a run that ends normally.
 * `enabled: false` keeps `tryAutoStartForConnector` out of it: a start node
 * without `triggerOn` defaults to "connect", so every `loadScenario` (the
 * reload included) would otherwise kick off a run of its own.
 */
export function runnableScenario(id: string, delaySeconds: number): string {
  return JSON.stringify({
    id,
    name: id,
    targetType: "connector",
    targetId: 1,
    enabled: false,
    trigger: { type: "manual" },
    nodes: [
      {
        id: "start-1",
        type: "start",
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      {
        id: "delay-1",
        type: "delay",
        position: { x: 0, y: 100 },
        data: { label: "Wait", delaySeconds },
      },
    ],
    edges: [{ id: "e1", source: "start-1", target: "delay-1" }],
  });
}

/**
 * The same graph as {@link runnableScenario} but left auto-startable: a `start`
 * node with no `triggerOn` defaults to "connect", so `loadScenario` starts it
 * the moment it lands on an Available charge point. That is the ordinary shape
 * of a scenario file, and the one `run_scenario_file` used to choke on.
 */
export function autoStartScenario(id: string, delaySeconds: number): string {
  const parsed = JSON.parse(runnableScenario(id, delaySeconds)) as Record<
    string,
    unknown
  >;
  delete parsed.enabled;
  delete parsed.trigger;
  return JSON.stringify(parsed);
}

/** The `delaySeconds` of the loaded definition's delay node. */
export function loadedDelaySeconds(
  server: TestServer,
  cpId: string,
  scenarioId: string,
): number | null {
  const definition = server.registry.get(cpId)?.getScenario(1, scenarioId);
  const node = definition?.nodes.find((n) => n.type === "delay") as
    { data?: { delaySeconds?: number } } | undefined;
  return node?.data?.delaySeconds ?? null;
}

/** The `duration` of the loaded definition's single delay node. */
export function loadedDelay(
  server: TestServer,
  cpId: string,
  scenarioId: string,
): number | null {
  const definition = server.registry.get(cpId)?.getScenario(1, scenarioId);
  const node = definition?.nodes[0] as { data?: { duration?: number } };
  return node?.data?.duration ?? null;
}
