import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { io } from "socket.io-client";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { runMigrations } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";
import { setProcessSteppedTime, setProcessTimeScale } from "../../timeScale";

// While a connector charges its register moves every second and its row waits
// for a checkpoint (docs/concepts/state-persistence.md). What the CSMS was
// told must be in the database before it is told.

const ORIGIN = Date.parse("2031-02-03T04:00:00Z");
const VERSIONS = ["OCPP-1.6J", "OCPP-2.0.1", "OCPP-2.1"] as const;
const RealWebSocket = globalThis.WebSocket;

const CHARGER = {
  connectors: [1, 2].map((connectorId) => ({
    connectorId,
    maxDeliveryPowerW: 50_000,
    meter: { energyFromPower: true },
  })),
};

function csms() {
  const registers = new Map<string, number>();
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => {
      const protocol = req.headers.get("sec-websocket-protocol")?.split(",")[0];
      return srv.upgrade(req, {
        headers: protocol ? { "sec-websocket-protocol": protocol.trim() } : {},
      })
        ? undefined
        : new Response("upgrade required", { status: 426 });
    },
    websocket: {
      message(ws, message) {
        const frame = JSON.parse(String(message)) as [
          number,
          string,
          string,
          Payload,
        ];
        if (frame[0] !== 2) return;
        calls++;
        for (const { connector, wh } of registersIn(frame[3])) {
          registers.set(String(connector), wh);
        }
        const now = new Date(ORIGIN).toISOString();
        const accepted = { status: "Accepted" };
        const answers: Record<string, unknown> = {
          BootNotification: { ...accepted, currentTime: now, interval: 300 },
          Heartbeat: { currentTime: now },
          Authorize: { idTagInfo: accepted, idTokenInfo: accepted },
          StartTransaction: { transactionId: calls, idTagInfo: accepted },
        };
        ws.send(JSON.stringify([3, frame[1], answers[frame[2]] ?? {}]));
      },
    },
  });
  return {
    url: server.url.toString().replace(/^http/, "ws"),
    /** The last register the CSMS was told, by connector. */
    registers,
    stop: () => server.stop(true),
  };
}

interface Payload {
  connectorId?: number;
  evse?: { id: number };
  evseId?: number;
  meterStop?: number;
  meterValue?: Array<{
    sampledValue: Array<{ measurand?: string; value: string | number }>;
  }>;
}

/** The import registers a CALL carries, with the connector when it says so. */
function registersIn(
  payload: Payload,
): Array<{ connector: number | undefined; wh: number }> {
  const connector =
    payload.connectorId ?? payload.evse?.id ?? payload.evseId ?? undefined;
  const sampled = (payload.meterValue ?? [])
    .flatMap((m) => m.sampledValue)
    .filter((v) => (v.measurand ?? DEFAULT_MEASURAND) === DEFAULT_MEASURAND)
    .map((v) => Number(v.value));
  return [
    ...sampled,
    ...(payload.meterStop === undefined ? [] : [payload.meterStop]),
  ].map((wh) => ({ connector, wh }));
}
const DEFAULT_MEASURAND = "Energy.Active.Import.Register";

const storedWh = (db: BunSqliteDatabase): number[] =>
  db
    .all<{ meter_value_wh: number }>(
      "SELECT meter_value_wh FROM connector_runtime ORDER BY connector_id",
    )
    .map((row) => row.meter_value_wh);

afterEach(() => {
  globalThis.WebSocket = RealWebSocket;
  setProcessTimeScale(1);
});

describe("a stored register is never behind what was sent", () => {
  for (const ocppVersion of VERSIONS) {
    it(`${ocppVersion}: at the moment a frame is written`, async () => {
      setProcessSteppedTime(ORIGIN);
      const db = BunSqliteDatabase.open(":memory:");
      runMigrations(db);
      const behind: string[] = [];
      let checked = 0;
      // Between the station and the socket: nothing has left yet.
      globalThis.WebSocket = class extends RealWebSocket {
        override send(data: string): void {
          const [type, , action, payload] = JSON.parse(data) as [
            number,
            string,
            string,
            Payload,
          ];
          if (type === 2) {
            const stored = storedWh(db);
            for (const { connector, wh } of registersIn(payload)) {
              checked++;
              const row =
                connector === undefined
                  ? Math.max(...stored)
                  : (stored[connector - 1] ?? -1);
              if (row < wh) {
                behind.push(
                  `${action} ${connector}: sent ${wh}, stored ${row}`,
                );
              }
            }
          }
          super.send(data);
        }
      } as typeof WebSocket;

      const server = csms();
      const bus = new EventBus();
      const registry = new CPRegistry(bus, db);
      const deps = createRuntimeDeps({ registry, bus });
      const rpc = (method: string, params: object = {}) =>
        runRpc(deps, { method, cpId: "CKPT", params } as never);
      const advance = async (by: number): Promise<void> => {
        await runRpc(deps, { method: "clock.advance", params: { by } });
        // The end of an advance is a checkpoint: the rows equal memory.
        const cp = registry.get("CKPT")!.chargePoint;
        expect(storedWh(db)).toEqual(
          [...cp.connectors.values()].map(
            // Not `meterValue`: reading that one moves the register on.
            (c) => c.snapshotRuntime().meterValueWh,
          ),
        );
      };
      try {
        registry.create(
          {
            cpId: "CKPT",
            wsUrl: server.url,
            connectors: 2,
            vendor: "V",
            model: "M",
            basicAuth: null,
            ocppVersion,
            chargerCapabilities: CHARGER,
          },
          { seedDefault: false },
        );
        const cp = registry.get("CKPT")!.chargePoint;
        for (const [key, value] of [
          ["MeterValueSampleInterval", "30"],
          ["ClockAlignedDataInterval", "70"],
          ["MeterValuesAlignedData", DEFAULT_MEASURAND],
          ["StopTxnSampledData", DEFAULT_MEASURAND],
        ]) {
          cp.configuration.applyChange(key!, value!);
        }
        await rpc("connect");
        await advance(0);
        for (const id of [1, 2]) {
          cp.evPlugIn(id);
          void cp.startTransaction("TAG", id);
          await advance(1_300);
          cp.updateConnectorStatus(id, "Charging" as never);
        }
        await advance(200_000);
        cp.sendMeterValue(1);
        await advance(7_700);
        // Offline the samples go to the stored queue, and out on reconnect.
        cp.disconnect();
        await advance(100_000);
        await rpc("connect");
        await advance(45_000);
        cp.stopTransaction(1);
        await advance(33_000);
        cp.stopTransaction(2);
        await advance(1_000);
      } finally {
        registry.shutdownAll();
        await server.stop();
      }
      expect(behind).toEqual([]);
      expect(checked).toBeGreaterThan(10);
      expect(Math.min(...storedWh(db))).toBeGreaterThan(3_000);
      db.close();
    }, 30_000);
  }

  it("after the daemon was killed in the middle of an advance", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ocpp-checkpoints-"));
    const file = path.join(dir, "state.db");
    const server = csms();
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = probe.port!;
    await probe.stop(true);
    const daemon = Bun.spawn(
      [
        process.execPath,
        path.join(import.meta.dir, "../../main.ts"),
        ...["--http-host", "127.0.0.1", "--http-port", String(port)],
        ...["--time-mode", "stepped", "--time-origin", "2031-02-03T04:00:00Z"],
        ...["--state-db", file, "--log-level", "error"],
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    const socket = io(`http://127.0.0.1:${port}`, {
      path: "/socket.io/",
      transports: ["websocket"],
      reconnectionDelay: 100,
      reconnectionDelayMax: 100,
    });
    const rpc = async (method: string, params: object, cpId?: string) => {
      const ack = (await socket.emitWithAck("rpc", {
        method,
        ...(cpId === undefined ? {} : { cpId }),
        params,
      })) as { ok: boolean; error?: unknown };
      if (!ack.ok) throw new Error(`${method}: ${JSON.stringify(ack.error)}`);
    };
    try {
      await new Promise<void>((done) => socket.once("connect", () => done()));
      await rpc("cp.create", {
        cpId: "KILLED",
        wsUrl: server.url,
        connectors: 1,
        vendor: "V",
        model: "M",
        seedDefaultScenario: false,
        autoConnect: false,
        chargerCapabilities: { connectors: [CHARGER.connectors[0]] },
      });
      await rpc("cp.config_keys.set", {
        cpId: "KILLED",
        key: "MeterValueSampleInterval",
        value: "30",
      });
      await rpc("connect", {}, "KILLED");
      await rpc("clock.settle", {});
      await rpc("ev_plug_in", { connector: 1 }, "KILLED");
      await rpc("start_transaction", { connector: 1, tagId: "TAG" }, "KILLED");
      await rpc("clock.advance", { by: 60_000 });
      const settled = server.registers.get("1") ?? 0;
      // Not awaited: the process dies while the hours go by.
      rpc("clock.advance", { by: 10 * 3_600_000 }).catch(() => undefined);
      while ((server.registers.get("1") ?? 0) < settled + 5_000) {
        await Bun.sleep(1);
      }
      daemon.kill("SIGKILL");
      await daemon.exited;
      await Bun.sleep(100);
      const told = server.registers.get("1")!;
      const db = BunSqliteDatabase.open(file);
      expect(storedWh(db)[0]).toBeGreaterThanOrEqual(told);
      db.close();
    } finally {
      socket.close();
      daemon.kill("SIGKILL");
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
