// cp.snapshot.import in a daemon without a state database: the same station as
// with one, and the old station untouched when anything fails.
import "reflect-metadata";
import { afterEach, describe, expect, it } from "bun:test";
import type { ServerWebSocket } from "bun";
import * as x509 from "@peculiar/x509";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { defaultAutoTrafficConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { SqliteConnectorSettingsRepository } from "@ocpp-cp-simulator/client/sqlite/SqliteConnectorSettingsRepository";
import { CPRegistry } from "../../server/CPRegistry";
import { EventBus } from "../../server/eventBus";
import {
  exportCpSnapshot,
  importCpSnapshot,
} from "../../server/rpc/cpSnapshot";
import { createRuntimeDeps, runRpc } from "../../server/socketServer";
import { setProcessSteppedTime, setProcessTimeScale } from "../../timeScale";
import type { ChargePointInitOptions } from "../../types";

const ORIGIN = Date.parse("2031-02-03T04:00:00Z");
const KEEP = {
  replace: true,
  keepOpenSession: true,
  keepWaitingMessages: true,
  keepReservations: true,
  keepChargingProfiles: true,
};
const cleanups: (() => void)[] = [];
x509.cryptoProvider.set(globalThis.crypto as Crypto);
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
  setProcessTimeScale(1);
});

/** A CSMS that accepts everything, and what each station wrote to it. */
function csms(v2: boolean) {
  const frames: Record<string, string[]> = {};
  const sockets = new Map<string, ServerWebSocket<{ id: string }>>();
  const mute = { on: false };
  let transactions = 0;
  let calls = 0;
  const answer = (action: string): object => {
    const accepted = { status: "Accepted" };
    switch (action) {
      case "BootNotification":
        return {
          ...accepted,
          currentTime: new Date(ORIGIN).toISOString(),
          interval: 300,
        };
      case "Heartbeat":
        return { currentTime: new Date(ORIGIN).toISOString() };
      case "Authorize":
        return v2 ? { idTokenInfo: accepted } : { idTagInfo: accepted };
      case "StartTransaction":
        return { transactionId: ++transactions, idTagInfo: accepted };
      default:
        return {};
    }
  };
  const server = Bun.serve<{ id: string }, never>({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) =>
      srv.upgrade(req, {
        data: { id: new URL(req.url).pathname.slice(1) },
        headers: { "sec-websocket-protocol": v2 ? "ocpp2.0.1" : "ocpp1.6" },
      })
        ? undefined
        : new Response("", { status: 426 }),
    websocket: {
      open: (ws) => void sockets.set(ws.data.id, ws),
      message(ws, raw) {
        (frames[ws.data.id] ??= []).push(String(raw));
        const [type, id, action] = JSON.parse(String(raw)) as [
          number,
          string,
          string,
        ];
        if (type === 2 && !mute.on)
          ws.send(JSON.stringify([3, id, answer(action)]));
      },
    },
  });
  cleanups.push(() => void server.stop(true));
  return {
    url: `ws://127.0.0.1:${server.port}/`,
    frames,
    mute,
    call: (cpId: string, action: string, payload: object) =>
      sockets
        .get(cpId)
        ?.send(JSON.stringify([2, `c${++calls}`, action, payload])),
  };
}

function daemon(withDatabase: boolean) {
  const db = withDatabase ? BunSqliteDatabase.open(":memory:") : null;
  const bus = new EventBus();
  const settings = new SqliteConnectorSettingsRepository(db);
  const registry = new CPRegistry(bus, db, {}, settings);
  cleanups.push(() => {
    for (const id of registry.list()) registry.remove(id, { notify: false });
    db?.close();
  });
  const deps = createRuntimeDeps({
    registry,
    bus,
    connectorSettingsRepository: settings,
  });
  const advance = (seconds: number) =>
    runRpc(deps, { method: "clock.advance", params: { by: seconds * 1000 } });
  return { registry, deps, advance };
}

const init = (
  cpId: string,
  wsUrl = "ws://127.0.0.1:65534/never",
  v2 = false,
): ChargePointInitOptions => ({
  cpId,
  wsUrl,
  connectors: 2,
  ocppVersion: v2 ? "OCPP-2.0.1" : "OCPP-1.6J",
  vendor: "v",
  model: "m",
  basicAuth: null,
  ...(v2 && { topology: { evses: [{ connectors: [{}, {}] }] } }),
  chargerCapabilities: {
    connectors: [1, 2].map((connectorId) => ({
      connectorId,
      maxDeliveryPowerW: 50_000,
      meter: { energyFromPower: true },
    })),
  },
});

function random(seed: number) {
  let x = seed * 7919 + 1;
  return (n: number) =>
    Math.floor(((x = (x * 48271) % 2147483647) / 2147483647) * n);
}

/** A snapshot file for comparing two runs: without the port of the CSMS, and
 *  with the timers in the order they were set in instead of the running number
 *  (which differs between the two daemons before any import, too). */
function comparable(file: unknown, url: string): unknown {
  const plain = JSON.parse(JSON.stringify(file).replaceAll(url, "ws://csms/"));
  const { timers } = plain.snapshot.station;
  if (!timers) return plain;
  const inOrder = Object.entries(
    timers.deadlines as Record<string, { seq: number }>,
  )
    .sort(([, a], [, b]) => a.seq - b.seq)
    .map(([name, { seq: _seq, ...timer }]) => [name, timer]);
  plain.snapshot.station.timers = inOrder;
  return plain;
}

/** One station: random operations, an import of its own snapshot into another
 *  station that has run, random operations there. */
async function life(withDatabase: boolean, seed: number, v2: boolean) {
  setProcessSteppedTime(ORIGIN);
  const server = csms(v2);
  const { registry, deps, advance } = daemon(withDatabase);
  const pick = random(seed);
  const operate = async (cpId: string, minutes: number) => {
    for (let minute = 0; minute < minutes; minute++) {
      const svc = () => registry.get(cpId)!;
      const connector = 1 + pick(2);
      const later = new Date(ORIGIN + (minute + 90) * 60_000).toISOString();
      const type = pick(2) ? "Operative" : "Inoperative";
      const token = { idToken: "TAG", type: "ISO14443" };
      switch (pick(9)) {
        case 0:
        case 1:
          svc().setEVSettings(connector, {
            batteryCapacityKwh: 60 + pick(20),
            initialSoc: 10 + pick(40),
          });
          // The other connector of the EVSE may be in use.
          try {
            svc().chargePoint.evPlugIn(connector);
          } catch {
            break;
          }
          void svc().chargePoint.startTransaction("TAG", connector);
          break;
        case 2:
          void svc().chargePoint.stopTransaction(connector);
          break;
        case 3:
          svc().disconnect();
          break;
        case 4:
          void svc()
            .connect()
            .catch(() => undefined);
          break;
        case 5:
          if (v2)
            server.call(cpId, "ChangeAvailability", {
              operationalStatus: type,
              evse: { id: 1, connectorId: connector },
            });
          else
            server.call(cpId, "ChangeAvailability", {
              connectorId: pick(3),
              type,
            });
          break;
        case 6:
          if (v2)
            server.call(cpId, "ReserveNow", {
              id: 1 + pick(4),
              expiryDateTime: later,
              idToken: token,
              evseId: 1,
            });
          else
            server.call(cpId, "ReserveNow", {
              connectorId: connector,
              expiryDate: later,
              idTag: "TAG",
              reservationId: 1 + pick(4),
            });
          break;
        case 7:
          if (v2)
            server.call(cpId, "SetVariables", {
              setVariableData: [
                {
                  attributeValue: String(60 + pick(600)),
                  component: { name: "OCPPCommCtrlr" },
                  variable: { name: "HeartbeatInterval" },
                },
              ],
            });
          else
            server.call(cpId, "ChangeConfiguration", {
              key: "MeterValueSampleInterval",
              value: String(30 + pick(90)),
            });
          break;
        default:
          server.call(
            cpId,
            "SendLocalList",
            v2
              ? {
                  versionNumber: minute + 1,
                  updateType: "Full",
                  localAuthorizationList: [
                    { idToken: token, idTokenInfo: { status: "Accepted" } },
                  ],
                }
              : {
                  listVersion: minute + 1,
                  updateType: "Full",
                  localAuthorizationList: [
                    { idTag: "TAG", idTagInfo: { status: "Accepted" } },
                  ],
                },
          );
      }
      // The frame sent to the station is on its way for a moment.
      await Bun.sleep(2);
      await advance(60);
    }
  };
  for (const cpId of ["src", "dst"]) {
    registry.create(init(cpId, server.url, v2), { seedDefault: false });
    void registry.get(cpId)!.connect();
    await advance(0);
    await operate(cpId, 12);
  }
  const source = exportCpSnapshot(deps, { cpId: "src", includeSecrets: true });
  registry.get("dst")!.disconnect();
  await advance(0);
  const before = server.frames.dst?.length ?? 0;
  const report = importCpSnapshot(deps, {
    cpId: "dst",
    file: source.file,
    ...KEEP,
  });
  const imported = exportCpSnapshot(deps, { cpId: "dst" });
  void registry.get("dst")!.connect();
  await advance(0);
  await operate("dst", 15);
  return {
    report,
    source: comparable(source.file, server.url),
    imported: comparable(imported.file, server.url),
    before,
    wire: server.frames,
    next: comparable(
      exportCpSnapshot(deps, { cpId: "dst", includeSecrets: true }).file,
      server.url,
    ),
  };
}

describe("cp.snapshot.import without a state database", () => {
  for (const v2 of [false, true]) {
    it(`brings up the station it brings up with one (${v2 ? "2.0.1, two connectors in an EVSE" : "1.6"})`, async () => {
      let frames = 0;
      let sessions = 0;
      for (let seed = 1; seed <= 8; seed++) {
        const stored = await life(true, seed, v2);
        const live = await life(false, seed, v2);
        expect(live).toEqual(stored);
        frames += stored.wire.dst.length - stored.before;
        sessions += JSON.stringify(stored.imported).includes('"inSession":true')
          ? 1
          : 0;
      }
      // Something happened after the imports, and some kept a session.
      expect(frames).toBeGreaterThan(100);
      expect(sessions).toBeGreaterThan(0);
    }, 60_000);
  }
});

describe("what the file does not cover", () => {
  const scenario = (id: string) =>
    ({
      id,
      name: id,
      targetType: "connector",
      targetId: 1,
      nodes: [
        { id: "start", type: "start", position: { x: 0, y: 0 }, data: {} },
      ],
      edges: [],
      trigger: { type: "manual" },
    }) as unknown as ScenarioDefinition;

  for (const withDatabase of [true, false]) {
    it(`stays with the station: scenarios, certificates, automatic traffic (${withDatabase ? "with" : "without"} a database)`, async () => {
      const { registry, deps } = daemon(withDatabase);
      registry.create(init("src"), { seedDefault: false });
      const old = registry.create(init("dst"), { seedDefault: false });
      old.loadScenario(2, scenario("mine"));
      const root = await x509.X509CertificateGenerator.createSelfSigned({
        name: "CN=Example root",
        keys: (await crypto.subtle.generateKey(
          { name: "ECDSA", namedCurve: "P-256" },
          true,
          ["sign", "verify"],
        )) as CryptoKeyPair,
        signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
        extensions: [new x509.BasicConstraintsExtension(true)],
      });
      const { status } =
        await old.chargePoint.certificateStore.installRootCertificate(
          "CsmsRootCertificate",
          root.toString("pem"),
          { maxEntries: 5 },
        );
      expect(status).toBe("Installed");
      const roots = old.chargePoint.certificateStore.listRootCertificates();
      const traffic = { ...defaultAutoTrafficConfig, enabled: true };
      await runRpc(deps, {
        method: "connector_settings.auto_traffic.save",
        params: { cpId: "dst", connectorId: 2, config: traffic },
      } as never);

      const { file } = exportCpSnapshot(deps, { cpId: "src" });
      importCpSnapshot(deps, { cpId: "dst", file });
      await Bun.sleep(0);

      const now = registry.get("dst")!;
      expect(now).not.toBe(old);
      expect(now.snapshotScenarios()).toEqual([
        { connectorId: 2, definition: scenario("mine") },
      ]);
      expect(now.chargePoint.certificateStore.listRootCertificates()).toEqual(
        roots,
      );
      expect(now.getAutoTrafficConfig(2)).toEqual(old.getAutoTrafficConfig(2));
      expect(now.getAutoTrafficConfig(2).enabled).toBe(true);
    });
  }
});

describe("a refused or failed import", () => {
  it.each([
    ["with", true],
    ["without", false],
  ])(
    "refuses a station that holds state, and takes one that never ran (%s a database)",
    (_name, withDatabase) => {
      const { registry, deps } = daemon(withDatabase);
      registry
        .create(init("src"))
        .chargePoint.configuration.applyChange("HeartbeatInterval", "123");
      registry.create(init("fresh"));
      registry.create(init("ran")).chargePoint.evPlugIn(1);
      const { file } = exportCpSnapshot(deps, { cpId: "src" });
      for (const cpId of ["src", "ran"]) {
        const before = registry.get(cpId);
        expect(() => importCpSnapshot(deps, { cpId, file })).toThrow(
          "already holds a stored state",
        );
        expect(registry.get(cpId)).toBe(before);
      }
      importCpSnapshot(deps, { cpId: "fresh", file });
      expect(
        registry
          .get("fresh")!
          .chargePoint.configuration.get("HeartbeatInterval")?.value,
      ).toBe(123);
      // An imported state counts, though the station has not run itself and the
      // file says nothing but that its connectors are free.
      registry.create(init("idle"));
      registry.create(init("copy"));
      const { file: idle } = exportCpSnapshot(deps, { cpId: "idle" });
      importCpSnapshot(deps, { cpId: "copy", file: idle });
      expect(() => importCpSnapshot(deps, { cpId: "copy", file })).toThrow(
        "already holds a stored state",
      );
    },
  );

  it("leaves the old station running when the new one cannot be built, without a database", async () => {
    setProcessSteppedTime(ORIGIN);
    const server = csms(false);
    const { registry, deps, advance } = daemon(false);
    registry
      .create(init("src"))
      .chargePoint.configuration.applyChange("HeartbeatInterval", "123");
    const old = registry.create(init("dst", server.url), {
      seedDefault: false,
    });
    old.chargePoint.configuration.applyChange("HeartbeatInterval", "77");
    const heard: string[] = [];
    old.onEvent((event) => heard.push(event.event));
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const sent = structuredClone(file) as unknown as {
      snapshot: { station: { chargingProfiles?: unknown } };
    };
    // Passes the checks and fails when it is put into the built station.
    sent.snapshot.station.chargingProfiles = {
      station: [
        {
          chargingProfileId: 1,
          connectorId: 0,
          chargingProfilePurpose: "ChargePointMaxProfile",
          chargingSchedulePeriods: [null],
        },
      ],
      connectors: {},
    };
    const install = old.chargePoint.applyChargingProfile;
    const prototype = Object.getPrototypeOf(old.chargePoint) as {
      applyChargingProfile: typeof install;
    };
    prototype.applyChargingProfile = () => {
      throw new Error("cannot be installed");
    };
    try {
      expect(() =>
        importCpSnapshot(deps, { cpId: "dst", file: sent as never, ...KEEP }),
      ).toThrow("cannot be installed");
    } finally {
      prototype.applyChargingProfile = install;
    }

    expect(registry.get("dst")).toBe(old);
    expect(old.chargePoint.configuration.get("HeartbeatInterval")?.value).toBe(
      77,
    );
    // It connects, and the stepped clock waits for its frames and moves its
    // timers as before.
    void old.connect();
    let counted = 0;
    for (const seconds of [0, 600]) {
      const { sent: frames } = (await advance(seconds)) as { sent: number };
      counted += frames;
    }
    expect(counted).toBe(server.frames.dst.length);
    const actions = server.frames.dst.map(
      (frame) => (JSON.parse(frame) as unknown[])[2],
    );
    expect(actions[0]).toBe("BootNotification");
    expect(actions.filter((a) => a === "Heartbeat").length).toBeGreaterThan(1);
    expect(heard.length).toBeGreaterThan(0);
    // It is still heard when it decides not to answer a CALL (#1785).
    old.chargePoint.setInboundCallPolicy("ClearCache", { kind: "ignore" });
    const read = new Promise<void>((resolve) => {
      const off = old.chargePoint.events.on("incomingCallCompleted", () => {
        off();
        resolve();
      });
    });
    server.call("dst", "ClearCache", {});
    await read;
    expect(
      await runRpc(deps, {
        method: "clock.advance",
        params: { by: 1000, budgetMs: 2000 },
      }),
    ).toMatchObject({ settled: true });
    server.mute.on = true;
    const waits = await runRpc(deps, {
      method: "clock.advance",
      params: { by: 300_000, budgetMs: 100 },
    });
    expect(waits).toMatchObject({ settled: false });
  });
});
