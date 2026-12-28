// `keepConnection` of a snapshot restore (#1759): the restored station goes on
// with the connection of the file. A station that was connected is compared
// with the same station that lost its network at that point.
import { afterEach, describe, expect, test } from "bun:test";
import { RepositoryStationStore } from "../../cp/domain/persistence/RepositoryStationStore";
import { continueConnectors } from "../../cp/domain/persistence/continueConnectors";
import {
  applyRestore,
  planRestore,
  type RestoreOptions,
  type RestoreReport,
} from "../../cp/domain/persistence/restoreSnapshot";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { StationRuntime } from "../../cp/infrastructure/charge-point/StationRuntime";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { createChargePointRepositories } from "../../cp/infrastructure/persistence/createChargePointRepositories";
import type { StationSnapshot } from "../../station-kernel/snapshot";
import type { WireVersion } from "./FakeCsms";
import { normalizeFrames } from "./normalize";
import { OCPP_VERSION_STRING, Rig, type RigOptions } from "./rig";

const CP_ID = "CP-GOLDEN";
const KEEP: RestoreOptions = {
  keepOpenSession: true,
  keepWaitingMessages: true,
  keepReservations: true,
  keepChargingProfiles: true,
  keepConnection: true,
};
/** No jitter: the time of the next attempt is known. */
const reconnectAfter = (baseDelayMs: number) =>
  ({ mode: "fixed", baseDelayMs, jitterMs: 0 }) as const;

const rigs: Rig[] = [];
const databases: BunSqliteDatabase[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
  for (const db of databases.splice(0)) db.close();
});

async function create(options: RigOptions): Promise<Rig> {
  const db = BunSqliteDatabase.open(":memory:");
  databases.push(db);
  const rig = await Rig.create({
    database: db,
    ...options,
    transportOptions: {
      bootOnReconnect: "spec",
      reconnect: reconnectAfter(100),
      ...options.transportOptions,
    } as never,
  });
  rigs.push(rig);
  return rig;
}

const snapshotOf = (rig: Rig) =>
  JSON.parse(JSON.stringify(rig.cp.snapshot(true))) as StationSnapshot;

interface Connection {
  link: string;
  reconnect?: { attempts: number; dueAt: number };
  bootRetries: number;
  outage?: { since: number };
}
const connectionOf = (snapshot: StationSnapshot) =>
  snapshot.connection?.data as Connection;

/** A new station at a CSMS of its own, from `snapshot`. */
async function restore(
  snapshot: StationSnapshot,
  options: RigOptions,
  keep: RestoreOptions = KEEP,
): Promise<{ rig: Rig; report: RestoreReport }> {
  const db = BunSqliteDatabase.open(":memory:");
  databases.push(db);
  const plan = planRestore(
    snapshot,
    OCPP_VERSION_STRING[options.version],
    keep,
  );
  applyRestore(
    new RepositoryStationStore(createChargePointRepositories(CP_ID, db), CP_ID),
    plan,
  );
  const rig = await create({ ...options, database: db, noConnect: true });
  const runtime = new StationRuntime(rig.cp);
  runtime.readBackConnectors();
  runtime.readBackEngine();
  return { rig, report: continueConnectors(rig.cp, plan) };
}

const calls = (rig: Rig, from = 0) =>
  rig.csms.frames
    .slice(from)
    .filter((f) => f.dir === "CP>" && f.kind === "call")
    .map((f) => f.action);

const open = (rig: Rig, nth: number) =>
  rig.until(() => rig.csms.openCount >= nth, `connection ${nth}`);

/** The connection is back and the station has gone on. */
async function back(rig: Rig, nth: number): Promise<void> {
  await rig.reconnected(nth);
  await rig.csms.settle();
}

const reserve = (rig: Rig) =>
  rig.csms.call(
    "ReserveNow",
    rig.is16
      ? {
          connectorId: 1,
          expiryDate: "2099-01-01T00:00:00.000Z",
          idTag: "TAG-RES",
          reservationId: 31,
        }
      : {
          id: 31,
          expiryDateTime: "2099-01-01T00:00:00.000Z",
          idToken: { idToken: "TAG-RES", type: "ISO14443" },
          evseId: 1,
        },
  );

const setups: [string, (rig: Rig) => Promise<void>][] = [
  ["idle", async () => {}],
  [
    "charging",
    async (rig) => {
      rig.plugIn();
      await rig.csms.settle();
      await rig.startLocal();
      const from = rig.csms.mark();
      rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
      // The report has its answer: a snapshot does not hold a message that is
      // on its way (#1742).
      await rig.csms.waitForFrame((f) => f.dir === "CP>", { from });
      await rig.csms.settle();
    },
  ],
  [
    "reserved",
    async (rig) => {
      await reserve(rig);
      await rig.csms.settle();
    },
  ],
];

for (const version of ["1.6", "2.0.1", "2.1"] as const) {
  describe(`a restore that keeps the connection (${version})`, () => {
    for (const boots of ["spec", "always"] as const) {
      for (const [name, setup] of setups) {
        // One is enough to see that the station boots.
        if (boots === "always" && name !== "charging") continue;
        test(`connected, ${name}, ${boots}: as after a loss of the network`, async () => {
          const options: RigOptions = {
            version,
            transportOptions: { bootOnReconnect: boots } as never,
          };
          const lost = await create(options);
          await setup(lost);
          const mark = lost.csms.mark();
          lost.csms.dropConnection();
          await back(lost, 2);

          const saved = await create(options);
          await setup(saved);
          const snapshot = snapshotOf(saved);
          expect(connectionOf(snapshot).link).toBe("open");
          await saved.dispose();
          rigs.splice(rigs.indexOf(saved), 1);
          const { rig, report } = await restore(snapshot, options);
          expect(report.notRestored).not.toContain("connection");
          expect(report.notRestored).not.toContain("registration");
          await back(rig, 1);

          expect(calls(rig).includes("BootNotification")).toBe(
            boots === "always",
          );
          expect(normalizeFrames(rig.csms.frames)).toEqual(
            normalizeFrames(lost.csms.frames.slice(mark)),
          );
          expect(rig.cp.getConnector(1)!.status).toBe(
            lost.cp.getConnector(1)!.status,
          );
          expect(rig.cp.heartbeat.intervalSeconds).toBe(
            lost.cp.heartbeat.intervalSeconds,
          );
          expect(rig.cp.reservationManager.getAllReservations()).toEqual(
            lost.cp.reservationManager
              .getAllReservations()
              .map((r) => ({ ...r, createdAt: expect.any(Date) })),
          );
        }, 60_000);
      }
    }

    test("between two attempts: the next one comes when it was due, with its count", async () => {
      const slow: RigOptions = {
        version,
        transportOptions: { reconnect: reconnectAfter(1_500) } as never,
      };
      const first = await create(slow);
      await reserve(first);
      await first.csms.settle();
      first.csms.dropConnection();
      await first.until(() => !first.cp.isOnline(), "the drop");
      const snapshot = snapshotOf(first);
      const { link, reconnect: next, outage } = connectionOf(snapshot);
      expect(link).toBe("waiting");
      expect(next!.attempts).toBe(1);
      expect(next!.dueAt - outage!.since).toBeGreaterThanOrEqual(1_400);

      const { rig, report } = await restore(snapshot, slow);
      expect(report.notRestored).not.toContain("reservations");
      const again = connectionOf(snapshotOf(rig));
      expect(again.reconnect!.attempts).toBe(next!.attempts);
      expect(
        Math.abs(again.reconnect!.dueAt - next!.dueAt),
      ).toBeLessThanOrEqual(2);
      expect(again.outage).toEqual(outage);
      const { rig: without } = await restore(
        snapshot,
        { version },
        { keepOpenSession: true },
      );
      await open(rig, 1);
      expect(Date.now()).toBeGreaterThanOrEqual(next!.dueAt - 5);
      await back(rig, 1);
      expect(calls(rig)).not.toContain("BootNotification");
      expect(
        rig.cp.reservationManager
          .getAllReservations()
          .map((r) => r.reservationId),
      ).toEqual([31]);
      expect(rig.cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
      // Not asked for: no connection at all.
      expect(without.csms.openCount).toBe(0);
    }, 60_000);

    test("rejected: silent on the new connection until the BootNotification is due", async () => {
      const responders = (interval: number) => ({
        BootNotification: () => ({
          result: {
            status: "Rejected",
            currentTime: new Date().toISOString(),
            interval,
          },
        }),
      });
      const first = await create({ version, responders: responders(3) });
      const snapshot = snapshotOf(first);
      const dueAt = snapshot.station.timers!.deadlines.bootRetry.dueAt;
      const { rig } = await restore(snapshot, { version });
      await open(rig, 1);
      await rig.csms.waitForFrame(
        (f) => f.dir === "CP>" && f.action === "BootNotification",
        { from: 0 },
      );
      expect(Date.now()).toBeGreaterThanOrEqual(dueAt - 5);
      expect(calls(rig)[0]).toBe("BootNotification");
      await rig.csms.settle();
      expect(rig.cp.bootAccepted).toBe(true);
      expect(connectionOf(snapshot).bootRetries).toBe(1);
    }, 60_000);

    test("disconnected by the operator: stays so, and boots at the next connect", async () => {
      const first = await create({ version });
      first.cp.disconnect();
      const snapshot = snapshotOf(first);
      expect(connectionOf(snapshot).link).toBe("off");
      const { rig } = await restore(snapshot, { version });
      expect(connectionOf(snapshotOf(rig)).link).toBe("off");
      await rig.connectAndBoot();
      expect(rig.csms.openCount).toBe(1);
    }, 60_000);
  });
}

// B01.FR.13: a reboot keeps the reservations. Between the restart and its
// Accepted boot the station holds them back.
for (const version of ["2.0.1", "2.1"] as const) {
  describe(`a snapshot between a restart and its Accepted boot (${version})`, () => {
    const pending = {
      BootNotification: () => ({
        result: {
          status: "Pending",
          currentTime: new Date().toISOString(),
          interval: 1,
        },
      }),
    };

    /** A reserved station that lost its power and waits for its boot. */
    async function rebooting(lostOnBoot = false): Promise<Rig> {
      let answer = {};
      const rig = await create({
        version,
        responders: {
          BootNotification: () => ({
            result: {
              status: "Accepted",
              currentTime: new Date().toISOString(),
              interval: 300,
              ...answer,
            },
          }),
        },
      });
      if (lostOnBoot) {
        rig.cp.stationOptions.set("runtime", {
          reservations: { lostOn: ["boot"] },
        });
      }
      await reserve(rig);
      await rig.csms.settle();
      expect(rig.cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
      answer = { status: "Pending", interval: 1 };
      const from = rig.csms.mark();
      rig.cp.powerLoss({ restoreAfterMs: 50 });
      await rig.csms.waitForFrame(
        (f) => f.dir === "CP>" && f.action === "BootNotification",
        { from },
      );
      await rig.csms.settle();
      expect(rig.cp.bootAccepted).toBe(false);
      expect(rig.cp.reservationManager.getAllReservations()).toEqual([]);
      return rig;
    }
    const held = (rig: Rig) =>
      rig.cp.reservationManager
        .getAllReservations()
        .map((r) => r.reservationId);
    const accepted = async (rig: Rig) => {
      await rig.until(() => rig.cp.bootAccepted, "the Accepted boot");
      await rig.csms.settle();
    };

    for (const drops of [false, true]) {
      test(`the reservation is there again after the boot${drops ? ", also when the connection was lost meanwhile" : ""}`, async () => {
        const first = await rebooting();
        if (drops) {
          first.csms.dropConnection();
          await first.until(() => !first.cp.isOnline(), "the drop");
        }
        const snapshot = snapshotOf(first);
        expect(connectionOf(snapshot).link).toBe(drops ? "waiting" : "open");
        const { rig, report } = await restore(snapshot, { version });
        expect(report.notRestored).not.toContain("reservations");
        expect(held(rig)).toEqual([]);
        await accepted(rig);
        expect(held(rig)).toEqual([31]);
        expect(rig.cp.getConnector(1)!.status).toBe(OCPPStatus.Reserved);
        expect(
          rig.csms.frames.filter(
            (f) =>
              f.action === "StatusNotification" &&
              JSON.stringify(f.payload).includes("Reserved"),
          ),
        ).toHaveLength(1);
      }, 60_000);
    }

    test("a second snapshot before the boot has it too", async () => {
      const snapshot = snapshotOf(await rebooting());
      const { rig: second } = await restore(snapshot, {
        version,
        responders: pending,
      });
      await second.csms.waitForFrame(
        (f) => f.dir === "CP>" && f.action === "BootNotification",
        { from: 0 },
      );
      await second.csms.settle();
      const { rig } = await restore(snapshotOf(second), { version });
      await accepted(rig);
      expect(held(rig)).toEqual([31]);
    }, 60_000);

    test("it is named when it does not come back", async () => {
      const snapshot = snapshotOf(await rebooting());
      for (const keep of [
        {},
        { keepReservations: true },
        { keepConnection: true },
      ]) {
        const { rig, report } = await restore(snapshot, { version }, keep);
        expect(report.notRestored).toContain("reservations");
        if (!("keepConnection" in keep)) continue;
        await accepted(rig);
        expect(held(rig)).toEqual([]);
        expect(rig.cp.getConnector(1)!.status).toBe(OCPPStatus.Available);
      }
    }, 60_000);

    test("a station that loses its reservations at a boot has none to carry", async () => {
      const snapshot = snapshotOf(await rebooting(true));
      const { report } = await restore(snapshot, { version }, {});
      expect(report.notRestored).not.toContain("reservations");
    }, 60_000);
  });
}

describe("the boot facts of a snapshot", () => {
  const version: WireVersion = "2.0.1";
  const urlOf = (fact: string | undefined) =>
    (JSON.parse(fact ?? "null") as unknown[])[1];

  test("a fact sent and not yet answered gets the address of this station back, and a later Accepted keeps the resume", async () => {
    // The BootNotification is sent and its answer never comes.
    const first = await create({
      version,
      noConnect: true,
      responders: { BootNotification: () => "silent" },
    });
    first.cp.connect();
    await first.csms.waitForFrame(
      (f) => f.dir === "CP>" && f.action === "BootNotification",
      { from: 0 },
    );
    const snapshot = snapshotOf(first);
    expect(snapshot.station.registration?.unanswered).toBe(true);
    // Without the address in the file: a file of this build.
    expect(urlOf(snapshot.station.registration?.sentFingerprint)).toBeNull();
    const { rig } = await restore(snapshot, { version });
    // The restored station sends the boot again before anything else (its
    // answer is not known), and that boot sets the fact itself, so the line
    // that puts the address back into `sentFingerprint` cannot be told apart
    // here by the wire; the unit test of the snapshot pins the file.
    expect(calls(rig)).toEqual([]);
    await back(rig, 1);
    await rig.csms.settle();
    expect(rig.cp.bootAccepted).toBe(true);
    const mark = rig.csms.mark();
    rig.csms.dropConnection();
    await back(rig, 2);
    expect(calls(rig, mark)).not.toContain("BootNotification");
  }, 60_000);

  test("a file of an older build, with the address in both facts, still restores and resumes", async () => {
    const first = await create({ version });
    const snapshot = snapshotOf(first);
    // As the older build wrote it: the address of the old CSMS in both facts.
    const old = JSON.stringify([
      JSON.parse(snapshot.station.registration!.bootedWith!)[0],
      "ws://old-csms.example/ocpp",
      JSON.parse(snapshot.station.registration!.bootedWith!)[2],
    ]);
    const aged = {
      ...snapshot,
      station: {
        ...snapshot.station,
        registration: {
          ...snapshot.station.registration,
          bootedWith: old,
          sentFingerprint: old,
        },
      },
    };
    const { rig } = await restore(aged, { version });
    await back(rig, 1);
    await rig.csms.settle();
    expect(calls(rig)).not.toContain("BootNotification");
    const mark = rig.csms.mark();
    rig.csms.dropConnection();
    await back(rig, 2);
    expect(calls(rig, mark)).not.toContain("BootNotification");
  }, 60_000);
});

describe("what a restore leaves out of the connection", () => {
  const version: WireVersion = "2.0.1";

  test("is named when it was not asked for, and when the file is of an older build", async () => {
    const first = await create({ version });
    const snapshot = snapshotOf(first);
    const plain = await restore(snapshot, { version }, {});
    expect(plain.report.notRestored).toContain("connection");
    expect(plain.report.notRestored).toContain("registration");
    const { connection: _none, ...older } = snapshot;
    const old = await restore(older, { version });
    expect(old.report.notRestored).toContain("connection");
    expect(connectionOf(snapshotOf(old.rig)).link).toBe("off");
  });

  test("names the reservations an outage holds, unless they come back", async () => {
    const first = await create({ version });
    await reserve(first);
    first.csms.dropConnection();
    await first.until(() => !first.cp.isOnline(), "the drop");
    const snapshot = snapshotOf(first);
    for (const [keep, named] of [
      [{}, true],
      [{ keepReservations: true }, true],
      [{ keepConnection: true }, true],
      [{ keepConnection: true, keepReservations: true }, false],
    ] as const) {
      const { report } = await restore(snapshot, { version }, keep);
      expect(report.notRestored.includes("reservations")).toBe(named);
    }
  });

  test("refuses a connection that is not one before anything is written", () => {
    const bad = {
      schema: 1,
      station: { schema: 1 },
      protocol: { version: "OCPP-2.0.1", state: null },
      connection: { v: 1, data: { link: "waiting" } },
    };
    expect(() => planRestore(bad, "OCPP-2.0.1")).toThrow(/connection/);
    expect(() =>
      planRestore({ ...bad, connection: { v: 2, data: {} } }, "OCPP-2.0.1"),
    ).toThrow(/version 2/);
  });

  test("the tariff and cost shown come back with the open session, and are named without it", async () => {
    const first = await create({ version });
    const tariffCost = {
      shown: {
        1: {
          transactionId: "T-1",
          tariff: null,
          runningCost: null,
          finalCost: {
            amount: 4.2,
            at: "2026-01-01T00:00:00.000Z",
            stoppedOffline: false,
          },
        },
      },
      pending: [
        {
          idToken: "TAG-9",
          tariff: {
            format: "UTF8",
            content: "0.30 per kWh",
            source: "Authorize",
            at: "2026-01-01T00:00:00.000Z",
          },
        },
      ],
    };
    first.cp.continuation.restoreTariffCost(tariffCost);
    const snapshot = snapshotOf(first);
    const kept = await restore(
      snapshot,
      { version },
      { keepOpenSession: true },
    );
    expect(kept.report.notRestored).not.toContain("tariffCost");
    expect(snapshotOf(kept.rig).station.tariffCost).toEqual(tariffCost);
    const plain = await restore(snapshot, { version }, {});
    expect(plain.report.notRestored).toContain("tariffCost");
    expect(snapshotOf(plain.rig).station.tariffCost).toBeUndefined();
  });
});
