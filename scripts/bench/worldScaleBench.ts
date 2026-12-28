// How fast does a large world run on the stepped clock (#1622)?
//
// N stations of one connector (OCPP 1.6J), M of them charging, a MeterValues
// every 60 s for each session, one `advance` per step of simulated time, a
// CSMS in a process of its own that answers at once. It reports wall time per
// simulated minute, frames, the CPU time of the simulator, of the CSMS and of
// the driver, memory, and the time to create and boot the world.
//
//   ulimit -n 65536
//   bun scripts/bench/worldScaleBench.ts --mode daemon --n 200 --charging 200
//   bun scripts/bench/worldScaleBench.ts --mode core   --n 5000 --charging 1000
//
// mode daemon: apps/cli in its own process, driven over the control plane
//   (Socket.IO: cp.create, set_ev_settings, start_transaction, clock.advance).
// mode core:   ChargePoint objects in this process, no control plane, no
//   database, no registry; the difference to `daemon` is what those cost.
//
// The sessions integrate the power (`meter.energyFromPower`), follow a vehicle
// with a taper and an energy target, and start in `--phases` groups spread over
// one minute, as they do when a driver starts them between its steps.
//
// --daemon-args "..." passes further flags to the daemon (a build that has a
// flag for the limit of control calls creates a world faster with it),
// --state-db <path> gives it a database, --no-physics computes nothing between
// two samples (what the frames alone cost), --listen <scope> adds a client that
// hears the events, --listen-events <a,b> narrows them to those kinds,
// --profile <file> writes a CPU profile of the daemon.
//
// `digest` is a hash over every frame of every station, in order. Two builds
// that print the same digest for the same arguments wrote the same wire: use it
// to check that a change for speed changed nothing else.
import { heapStats } from "bun:jsc";
import { readFileSync } from "node:fs";
import path from "node:path";
import { io, type Socket } from "socket.io-client";
import type { ChargePoint } from "../../packages/core/src/cp/domain/charge-point/ChargePoint.ts";
import { writeConfigurationKey } from "../../packages/core/src/cp/domain/charge-point/configurationAccess.ts";
import { createChargePoint } from "../../packages/core/src/cp/infrastructure/charge-point/createChargePoint.ts";
import {
  createSteppedTime,
  type SteppedTime,
} from "../../packages/core/src/cp/infrastructure/time/steppedTime.ts";

const ORIGIN = "2031-02-03T04:00:00.000Z";
const MINUTE = 60_000;
const BUDGET_MS = 600_000;
const RATED_W = 50_000;

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

// ---- the CSMS, in a child process -----------------------------------------

interface CsmsStats {
  received: number;
  bytes: number;
  cpuMs: number;
  digest: string;
  actions: Record<string, number>;
}

function runCsms(): void {
  let received = 0;
  let bytes = 0;
  const actions: Record<string, number> = {};
  const hashes = new Map<string, bigint>();
  const transactions = new Map<string, number>();
  const now = ORIGIN;
  const answer = (cpId: string, action: string): unknown => {
    switch (action) {
      case "BootNotification":
        return { status: "Accepted", currentTime: now, interval: 300 };
      case "Heartbeat":
        return { currentTime: now };
      case "Authorize":
        return { idTagInfo: { status: "Accepted" } };
      case "StartTransaction": {
        // By station, so that the ids do not depend on who came first.
        const id = (transactions.get(cpId) ?? 0) + 1;
        transactions.set(cpId, id);
        return { transactionId: id, idTagInfo: { status: "Accepted" } };
      }
      default:
        return {};
    }
  };
  const server = Bun.serve<{ cpId: string }, never>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/stats") {
        const cpu = process.cpuUsage();
        const all = [...hashes].sort(([a], [b]) => (a < b ? -1 : 1));
        const stats: CsmsStats = {
          received,
          bytes,
          cpuMs: (cpu.user + cpu.system) / 1000,
          digest: Bun.hash(all.map(([k, v]) => `${k}:${v}`).join()).toString(
            16,
          ),
          actions,
        };
        return Response.json(stats);
      }
      const cpId = decodeURIComponent(url.pathname.slice(1));
      return srv.upgrade(req, {
        data: { cpId },
        headers: { "sec-websocket-protocol": "ocpp1.6" },
      })
        ? undefined
        : new Response("upgrade required", { status: 426 });
    },
    websocket: {
      message(ws, raw) {
        const text = String(raw);
        const { cpId } = ws.data;
        received++;
        bytes += text.length;
        hashes.set(
          cpId,
          Bun.hash(
            text,
            (hashes.get(cpId) ?? 0n) & 0xffffffffffffffffn,
          ) as bigint,
        );
        const frame = JSON.parse(text) as [number, string, string];
        if (frame[0] !== 2) return;
        actions[frame[2]] = (actions[frame[2]] ?? 0) + 1;
        ws.send(JSON.stringify([3, frame[1], answer(cpId, frame[2])]));
      },
    },
  });
  console.log(`CSMS ${server.port}`);
}

// ---- helpers --------------------------------------------------------------

/** User plus system CPU time of a process, ms (Linux). */
function cpuMsOf(pid: number): number {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(f[11]) + Number(f[12])) * 10; // 100 ticks per second
}

/** Resident memory of a process, MB: now and at its highest. */
function rssOf(pid: number): { now: number; peak: number } {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const mb = (key: string): number =>
    Math.round(
      Number(new RegExp(`${key}:\\s+(\\d+)`).exec(status)?.[1]) / 1024,
    );
  return { now: mb("VmRSS"), peak: mb("VmHWM") };
}

async function firstLine(
  stream: ReadableStream<Uint8Array>,
  pattern: RegExp,
): Promise<RegExpExecArray> {
  const decoder = new TextDecoder();
  let text = "";
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`the process ended without ${pattern}: ${text}`);
    text += decoder.decode(value, { stream: true });
    const hit = pattern.exec(text);
    if (hit) {
      reader.releaseLock();
      return hit;
    }
  }
}

/** Run `work` for every index, `width` at a time. */
async function each(
  count: number,
  width: number,
  work: (i: number) => Promise<unknown>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, count) }, async () => {
      while (next < count) await work(next++);
    }),
  );
}

// ---- the world ------------------------------------------------------------

const cpIdOf = (i: number): string => `W${String(i).padStart(5, "0")}`;

const CHARGER = {
  connectors: [
    {
      connectorId: 1,
      maxDeliveryPowerW: RATED_W,
      // --no-physics: nothing is computed between two samples, which leaves
      // the cost of the frames, the timers and the clock.
      ...(flag("no-physics") ? {} : { meter: { energyFromPower: true } }),
    },
  ],
  powerSharing: { totalPowerW: RATED_W, strategy: "active" as const },
};
const KEYS: ReadonlyArray<readonly [string, string]> = [
  ["MeterValueSampleInterval", "60"],
  [
    "MeterValuesSampledData",
    "Energy.Active.Import.Register,Power.Active.Import",
  ],
  ["ConnectionTimeOut", "0"],
];

/** Vehicles that differ, so that they do not all taper at the same second. */
function vehicle(i: number) {
  return {
    modelName: "Vehicle",
    batteryCapacityKwh: 60 + (i % 7) * 5,
    maxChargingPowerKw: 40 + (i % 13) * 5,
    initialSoc: 10 + (i % 31),
    targetSoc: 100,
    currentType: "DC" as const,
    chargingCurve: [
      { socPercent: 0, powerFraction: 1 },
      { socPercent: 60 + (i % 21), powerFraction: 1 },
      { socPercent: 100, powerFraction: 0.2 },
    ],
    ...(flag("no-physics")
      ? {}
      : {
          vehicleBehavior: {
            policy: { type: "target-soc" as const },
            intent: { requestedEnergyWh: Number(arg("energy", "70000")) },
          },
        }),
  };
}

interface Ack<T> {
  ok: boolean;
  result?: T;
  error?: { code: string };
}

interface Step {
  sent: number;
  fired: number;
}

interface World {
  /** The process that runs the stations. */
  readonly pid: number;
  create(i: number): Promise<void>;
  connectAll(n: number): Promise<void>;
  start(i: number): Promise<void>;
  advance(ms: number): Promise<Step>;
  heapMb(): number | null;
  close(): Promise<void>;
}

function coreWorld(csmsUrl: string): World {
  const time: SteppedTime = createSteppedTime({ start: Date.parse(ORIGIN) });
  const cps: ChargePoint[] = [];
  return {
    pid: process.pid,
    create(i) {
      const id = cpIdOf(i);
      const cp = createChargePoint(
        id,
        { chargePointVendor: "Example", chargePointModel: "Full" },
        1,
        csmsUrl,
        null,
        null,
        null,
        {},
        [],
        "OCPP-1.6J",
        {
          inboundValidation: "enforce",
          capabilityProfile: { statusTransitions: "enforce" },
          chargerCapabilities: CHARGER,
        },
        undefined,
        undefined,
        undefined,
        undefined,
        { clock: time.clockFor(id), seed: `stepped:${Date.parse(ORIGIN)}` },
      );
      cp.logger.setEnabledTypes();
      cp.events.on("error", () => undefined);
      for (const [key, value] of KEYS) {
        writeConfigurationKey(cp.configuration, false, key, value, cp.logger);
      }
      time.attach(cp);
      cps[i] = cp;
      return Promise.resolve();
    },
    async connectAll(n) {
      // In batches: the listen backlog of the CSMS is short.
      for (let i = 0; i < n; i += 200) {
        for (const cp of cps.slice(i, i + 200)) cp.connect();
        await time.settle({ budgetMs: BUDGET_MS });
      }
    },
    start(i) {
      const cp = cps[i]!;
      cp.getConnector(1)!.applyEvSettingsOverride(vehicle(i));
      cp.evPlugIn(1);
      cp.startTransaction("TAG", 1);
      return Promise.resolve();
    },
    advance: async (ms) => {
      const r = await time.advance({ by: ms }, { budgetMs: BUDGET_MS });
      if (!r.settled) throw new Error("the advance did not settle");
      return r;
    },
    heapMb() {
      Bun.gc(true);
      Bun.gc(true);
      const h = heapStats();
      if (flag("objects")) {
        const top = Object.entries(h.objectTypeCounts)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 14)
          .map(([k, v]) => `${k} ${(v / Math.max(1, cps.length)).toFixed(1)}`);
        console.error(`objects per station: ${top.join(", ")}`);
      }
      return (h.heapSize + h.extraMemorySize) / 1048576;
    },
    close: () => Promise.resolve(),
  };
}

async function daemonWorld(csmsUrl: string): Promise<World> {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const main = path.join(import.meta.dir, "../../apps/cli/src/main.ts");
  const profile = arg("profile", "");
  const stateDb = arg("state-db", "");
  const proc = Bun.spawn(
    [
      process.execPath,
      ...(profile
        ? [
            "--cpu-prof",
            `--cpu-prof-dir=${path.dirname(profile)}`,
            `--cpu-prof-name=${path.basename(profile)}`,
          ]
        : []),
      main,
      ...["--http-host", "127.0.0.1", "--http-port", String(port)],
      ...["--time-mode", "stepped", "--time-origin", ORIGIN],
      ...["--log-level", "error"],
      ...(stateDb ? ["--state-db", stateDb] : []),
      ...arg("daemon-args", "").split(" ").filter(Boolean),
    ],
    { stdout: "ignore", stderr: "inherit" },
  );
  // The daemon limits the calls of one connection, so the thousands that make
  // a world go over several.
  const sockets: Socket[] = Array.from({ length: 50 }, () =>
    io(`http://127.0.0.1:${port}`, {
      path: "/socket.io/",
      transports: ["websocket"],
      forceNew: true,
      reconnectionDelay: 100,
      reconnectionDelayMax: 100,
    }),
  );
  await Promise.all(
    sockets.map((s) => new Promise<void>((done) => s.once("connect", done))),
  );
  let turn = 0;
  // --listen <scope>: a client (a console) that hears the events of the run.
  let events = 0;
  let eventBytes = 0;
  const scope = arg("listen", "");
  const kinds = arg("listen-events", "");
  const listener = scope
    ? io(`http://127.0.0.1:${port}`, { transports: ["websocket"] })
    : null;
  const listen = async (): Promise<void> => {
    if (!listener) return;
    const began = performance.now();
    listener.on("event", (e: unknown) => {
      events++;
      eventBytes += JSON.stringify(e).length;
    });
    const ack = (await listener.emitWithAck("events.subscribe", {
      scope,
      ...(kinds ? { events: kinds.split(",") } : {}),
    })) as Record<string, unknown>;
    console.error(
      `subscribe ${scope}: ${Math.round(performance.now() - began)} ms, ${JSON.stringify(ack).length} bytes`,
    );
  };
  const rpc = async <T>(
    method: string,
    params: Record<string, unknown>,
    cpId?: string,
  ): Promise<T> => {
    let ack: Ack<T>;
    for (;;) {
      ack = (await sockets[turn++ % sockets.length]!.emitWithAck("rpc", {
        method,
        ...(cpId === undefined ? {} : { cpId }),
        params,
      })) as Ack<T>;
      if (ack.error?.code !== "rate_limited") break;
      await Bun.sleep(10);
    }
    if (!ack.ok) {
      throw new Error(`${method}: ${JSON.stringify(ack.error ?? ack)}`);
    }
    return ack.result as T;
  };
  const advance = async (ms: number): Promise<Step> => {
    const r = await rpc<Step & { settled: boolean }>("clock.advance", {
      by: ms,
      budgetMs: BUDGET_MS,
    });
    if (!r.settled) throw new Error("the advance did not settle");
    return r;
  };
  return {
    pid: proc.pid,
    async create(i) {
      const cpId = cpIdOf(i);
      await rpc("cp.create", {
        cpId,
        wsUrl: csmsUrl,
        ocppVersion: "OCPP-1.6J",
        connectors: 1,
        vendor: "Example",
        model: "Full",
        seedDefaultScenario: false,
        autoConnect: false,
        inboundValidation: "enforce",
        capabilityProfile: { statusTransitions: "enforce" },
        chargerCapabilities: CHARGER,
      });
      for (const [key, value] of KEYS) {
        await rpc("cp.config_keys.set", { cpId, key, value });
      }
    },
    async connectAll(n) {
      await each(n, 48, (i) => rpc("connect", {}, cpIdOf(i)));
      await advance(0);
      if (!listener) return;
      const began = performance.now();
      const list = await rpc<unknown>("cp.list", {});
      console.error(
        `cp.list: ${Math.round(performance.now() - began)} ms, ${JSON.stringify(list).length} bytes`,
      );
      await listen();
    },
    async start(i) {
      const cpId = cpIdOf(i);
      await rpc(
        "set_ev_settings",
        { connector: 1, settings: vehicle(i) },
        cpId,
      );
      await rpc("ev_plug_in", { connector: 1 }, cpId);
      const r = await rpc<{ started: boolean }>(
        "start_transaction",
        { connector: 1, tagId: "TAG" },
        cpId,
      );
      if (!r.started) throw new Error(`${cpId} did not start`);
    },
    advance,
    heapMb: () => null,
    async close() {
      if (listener) console.error(`events: ${events}, ${eventBytes} bytes`);
      listener?.close();
      for (const s of sockets) s.close();
      proc.kill("SIGTERM");
      await proc.exited;
    },
  };
}

// ---- main -----------------------------------------------------------------

async function main(): Promise<void> {
  const mode = arg("mode", "core");
  const n = Number(arg("n", "200"));
  const charging = Math.min(n, Number(arg("charging", String(n))));
  const minutes = Number(arg("minutes", "10"));
  const stepMs = Number(arg("step", "10")) * 1000;
  const phases = Number(arg("phases", "6"));

  const csms = Bun.spawn([process.execPath, import.meta.path, "--csms"], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const port = (await firstLine(csms.stdout, /CSMS (\d+)\n/))[1];
  const stats = async (): Promise<CsmsStats> =>
    (
      await fetch(`http://127.0.0.1:${port}/stats`)
    ).json() as Promise<CsmsStats>;
  const url = `ws://127.0.0.1:${port}/`;
  const world = mode === "daemon" ? await daemonWorld(url) : coreWorld(url);
  try {
    const rss0 = rssOf(world.pid).now;
    const heap0 = world.heapMb();
    const t0 = performance.now();
    await each(n, 32, (i) => world.create(i));
    const createMs = performance.now() - t0;
    const heapCreated = world.heapMb();
    const t1 = performance.now();
    await world.connectAll(n);
    const bootMs = performance.now() - t1;
    const rssBooted = rssOf(world.pid).now;
    const heapBooted = world.heapMb();

    // Idle.
    const window = async (length: number) => {
      const csms0 = await stats();
      const cpu0 = cpuMsOf(world.pid);
      const own0 = cpuMsOf(process.pid);
      const began = performance.now();
      let fired = 0;
      let slowest = 0;
      for (let left = length * MINUTE; left > 0; left -= stepMs) {
        const s = performance.now();
        fired += (await world.advance(Math.min(stepMs, left))).fired;
        slowest = Math.max(slowest, performance.now() - s);
      }
      const wall = performance.now() - began;
      const csms1 = await stats();
      const per = (x: number): number => Math.round((x / length) * 10) / 10;
      const framesIn = csms1.received - csms0.received;
      return {
        msPerSimMinute: per(wall),
        speed: Math.round((length * MINUTE) / wall),
        slowestStepMs: Math.round(slowest),
        framesPerSimMinute: per(framesIn),
        timersPerSimMinute: per(fired),
        cpuMsPerSimMinute: {
          simulator: per(cpuMsOf(world.pid) - cpu0),
          csms: per(csms1.cpuMs - csms0.cpuMs),
          ...(world.pid === process.pid
            ? {}
            : { driver: per(cpuMsOf(process.pid) - own0) }),
        },
      };
    };
    await world.advance(MINUTE);
    const idle = flag("no-idle") ? null : await window(minutes);

    let session = null;
    let startMs = 0;
    let heapCharging: number | null = null;
    if (charging > 0) {
      const t2 = performance.now();
      const gap = Math.floor(MINUTE / phases);
      for (let p = 0; p < phases; p++) {
        const members: number[] = [];
        for (let i = p; i < charging; i += phases) members.push(i);
        await each(members.length, 32, (k) => world.start(members[k]!));
        await world.advance(gap);
      }
      startMs = performance.now() - t2;
      await world.advance(2 * MINUTE);
      session = await window(minutes);
      heapCharging = world.heapMb();
    }
    const rssEnd = rssOf(world.pid);
    const end = await stats();
    const kb = (a: number | null, b: number | null, of: number) =>
      a === null || b === null ? null : Math.round(((b - a) * 1024) / of);
    console.log(
      JSON.stringify(
        {
          mode,
          n,
          charging,
          stepS: stepMs / 1000,
          phases,
          createMs: Math.round(createMs),
          bootMs: Math.round(bootMs),
          startMs: Math.round(startMs),
          idle,
          session,
          rssMb: {
            empty: rss0,
            booted: rssBooted,
            end: rssEnd.now,
            peak: rssEnd.peak,
          },
          rssPerStationKb: Math.round(((rssBooted - rss0) * 1024) / n),
          heapPerStationKb: {
            created: kb(heap0, heapCreated, n),
            booted: kb(heap0, heapBooted, n),
            extraPerSession:
              charging > 0 ? kb(heapBooted, heapCharging, charging) : null,
          },
          frames: end.received,
          bytesPerFrame: Math.round(end.bytes / Math.max(1, end.received)),
          actions: end.actions,
          digest: end.digest,
        },
        null,
        flag("json") ? 0 : 1,
      ),
    );
  } finally {
    await world.close();
    csms.kill();
  }
  process.exit(0);
}

if (flag("csms")) runCsms();
else await main();
