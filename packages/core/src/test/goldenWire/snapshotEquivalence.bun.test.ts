// A station that is stopped in the middle, snapshotted, restored into a new
// station and run on, against the same run that was not interrupted (M11).
//
// The restore puts the snapshot into the station's store; the new station then
// comes back as it does after a restart (the connectors are read back as the
// daemon does once it has built them). So what a restart loses on purpose
// (D3) is lost here too, and the test names it instead of hiding it:
//
//  - The new station connects afresh: its handshake (BootNotification, the
//    status reports after it) is not in the uninterrupted run, so the compared
//    frames are the ones after it. The case with messages waiting compares the
//    whole new connection, because the replay is part of it.
//  - A reservation is not stored by a restart, so a restored station has none,
//    and likewise no charging profile, unless the restore is asked to keep them
//    (`keepReservations`, `keepChargingProfiles`; the cases that do so say
//    "kept" and have no difference).
//  - The error code of a faulted connector is not stored either.
import { afterEach, describe, expect, test } from "bun:test";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { createChargePointRepositories } from "../../cp/infrastructure/persistence/createChargePointRepositories";
import { RepositoryStationStore } from "../../cp/domain/persistence/RepositoryStationStore";
import { continueConnectors } from "../../cp/domain/persistence/continueConnectors";
import {
  applyRestore,
  planRestore,
} from "../../cp/domain/persistence/restoreSnapshot";
import { StationRuntime } from "../../cp/infrastructure/charge-point/StationRuntime";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import type { SnapshotPart } from "../../station-kernel/snapshot";
import type { WireVersion } from "./FakeCsms";
import { normalizeFrames } from "./normalize";
import { OCPP_VERSION_STRING, Rig } from "./rig";

const FUTURE = "2099-01-01T00:00:00.000Z";
const CP_ID = "CP-GOLDEN";

interface Scenario {
  readonly name: string;
  /** Up to the point the station is stopped at. */
  readonly setup: (rig: Rig) => Promise<void>;
  /** From there on, in the uninterrupted run and in the restored one. */
  readonly goOn: (rig: Rig) => Promise<unknown>;
  /** The restored station only connects (what waited in its outbox is
   *  delivered on its own); the compared frames are the messages that waited,
   *  not the handshake, which on 2.x differs between a first connection and a
   *  reconnection. */
  readonly onlyDelivered?: readonly string[];
  /** The station that is stopped has no database (what waits in its queue is
   *  in memory only); the restored one has, as the rows must go somewhere. */
  readonly withoutDatabase?: boolean;
  /** Slices a restart loses that this case asks the restore to keep. */
  readonly keep?: {
    readonly keepReservations?: boolean;
    readonly keepChargingProfiles?: boolean;
  };
  /** What a restart does not keep and so the restored run lacks or adds: why,
   *  and what the restored run is, as a function of the uninterrupted one. */
  readonly difference?: {
    readonly why: string;
    readonly calls?: (straight: string[], is16: boolean) => string[];
    readonly lines?: (straight: string[]) => string[];
  };
}

const reserve = (rig: Rig) =>
  rig.csms.call(
    "ReserveNow",
    rig.is16
      ? {
          connectorId: 1,
          expiryDate: FUTURE,
          idTag: "TAG-RES",
          reservationId: 31,
        }
      : {
          id: 31,
          expiryDateTime: FUTURE,
          idToken: { idToken: "TAG-RES", type: "ISO14443" },
          evseId: 1,
        },
  );

/** A 3000 W profile on the connector, and what the station says it is
 *  charging at under it over the next ten minutes. */
const limit = (rig: Rig) =>
  rig.csms.call(
    "SetChargingProfile",
    rig.is16
      ? {
          connectorId: 1,
          csChargingProfiles: {
            chargingProfileId: 7,
            stackLevel: 1,
            chargingProfilePurpose: "TxDefaultProfile",
            chargingProfileKind: "Absolute",
            chargingSchedule: {
              chargingRateUnit: "W",
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 3000 }],
            },
          },
        }
      : {
          evseId: 1,
          chargingProfile: {
            id: 7,
            stackLevel: 1,
            chargingProfilePurpose: "TxDefaultProfile",
            chargingProfileKind: "Absolute",
            chargingSchedule: [
              {
                id: 1,
                chargingRateUnit: "W",
                chargingSchedulePeriod: [{ startPeriod: 0, limit: 3000 }],
              },
            ],
          },
        },
  );

/** A Relative TxProfile on the running session: 7000 W, and 3000 W from four
 *  seconds after the start of the transaction. */
const relativeTxProfile = (rig: Rig) => {
  const schedule = {
    chargingRateUnit: "W",
    chargingSchedulePeriod: [
      { startPeriod: 0, limit: 7000 },
      { startPeriod: 4, limit: 3000 },
    ],
  };
  const common = {
    stackLevel: 1,
    chargingProfilePurpose: "TxProfile",
    chargingProfileKind: "Relative",
    transactionId: rig.transactionId(1),
  };
  return rig.csms.call(
    "SetChargingProfile",
    rig.is16
      ? {
          connectorId: 1,
          csChargingProfiles: {
            chargingProfileId: 9,
            ...common,
            chargingSchedule: schedule,
          },
        }
      : {
          evseId: 1,
          chargingProfile: {
            id: 9,
            ...common,
            chargingSchedule: [{ id: 1, ...schedule }],
          },
        },
  );
};

/** The cap the station applies to the session now, and again once the change
 *  of the schedule is due (counted from the start of the transaction). */
async function limitsAcrossTheChange(rig: Rig): Promise<number[]> {
  const connector = rig.cp.getConnector(1)!;
  const seen = [connector.currentScheduleLimitWatts()];
  const due = connector.transaction!.startTime.getTime() + 4500;
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, due - Date.now())),
  );
  seen.push(connector.currentScheduleLimitWatts());
  return seen;
}

const composite = (rig: Rig) =>
  rig.csms.call(
    "GetCompositeSchedule",
    rig.is16
      ? { connectorId: 1, duration: 600, chargingRateUnit: "W" }
      : { evseId: 1, duration: 600, chargingRateUnit: "W" },
  );

/** A status change, and its report on the wire (a settle alone can return
 *  before the first frame of a step is sent). */
async function statusTo(rig: Rig, status: OCPPStatus): Promise<void> {
  const from = rig.csms.mark();
  // 2.x has no Preparing, Charging, ...: all of them are Occupied.
  const shown =
    rig.is16 ||
    ["Available", "Faulted", "Unavailable", "Reserved"].includes(status)
      ? status
      : "Occupied";
  rig.cp.updateConnectorStatus(1, status);
  await rig.csms.waitForFrame(
    (f) => {
      if (f.dir !== "CP>" || f.action !== "StatusNotification") return false;
      const p = f.payload as { status?: string; connectorStatus?: string };
      return (p.status ?? p.connectorStatus) === shown;
    },
    { from },
  );
  await rig.csms.settle();
}

const scenarios: Scenario[] = [
  {
    name: "idle",
    setup: async () => {},
    goOn: async (rig) => {
      rig.plugIn();
      await rig.csms.settle();
      await rig.startLocal();
      await rig.stopAndSettle(1, "Local");
    },
  },
  {
    name: "plugged in",
    setup: async (rig) => {
      await statusTo(rig, OCPPStatus.Preparing);
    },
    goOn: async (rig) => {
      await rig.startLocal();
      await rig.stopAndSettle(1, "Local");
    },
    difference: {
      why: "after its boot an idle connector is Available again (a restart resets it), so the session start reports Preparing once more",
      calls: (straight, is16) =>
        straight.flatMap((call) =>
          call === "Authorize"
            ? [call, `StatusNotification(${is16 ? "Preparing" : "Occupied"})`]
            : [call],
        ),
    },
  },
  {
    name: "charging",
    setup: async (rig) => {
      await statusTo(rig, OCPPStatus.Preparing);
      await rig.startLocal();
      const from = rig.csms.mark();
      rig.cp.setMeterValue(1, 1500);
      rig.cp.sendMeterValue(1);
      await rig.csms.waitForFrame((f) => f.action === "MeterValues", { from });
      await rig.csms.settle();
    },
    goOn: async (rig) => {
      const from = rig.csms.mark();
      rig.cp.setMeterValue(1, 4200);
      rig.cp.sendMeterValue(1);
      await rig.csms.waitForFrame((f) => f.action === "MeterValues", { from });
      await rig.csms.settle();
      await rig.stopAndSettle(1, "Local");
    },
  },
  {
    name: "faulted",
    setup: async (rig) => {
      const connector = rig.cp.getConnector(1)!;
      connector.currentErrorCode = "GroundFailure" as never;
      connector.errorInfo = "ground fault on the cable";
      await statusTo(rig, OCPPStatus.Faulted);
    },
    goOn: async (rig) => {
      await statusTo(rig, OCPPStatus.Available);
      rig.plugIn();
      await rig.csms.settle();
    },
    difference: {
      why: "a restart does not keep the error code of a connector, and the station's boot resets it",
      calls: (straight) => straight.map((c) => c.replace("/GroundFailure", "")),
    },
  },
  {
    name: "reserved",
    setup: async (rig) => {
      await reserve(rig);
      await rig.csms.settle();
    },
    goOn: async (rig) => {
      rig.plugIn();
      await rig.csms.settle();
      await rig.startLocal("TAG-RES");
      await rig.stopAndSettle(1, "Local");
    },
    difference: {
      why: "a restart does not keep reservations: the restored station has none, and its session start names none",
      lines: (straight) =>
        straight.map((l) =>
          l
            .replace(',"reservationId":31', "")
            .replace('"reservationId":31,', ""),
        ),
    },
  },
  {
    name: "reserved, kept",
    keep: { keepReservations: true },
    setup: async (rig) => {
      await reserve(rig);
      await rig.csms.settle();
    },
    goOn: async (rig) => {
      rig.plugIn();
      await rig.csms.settle();
      await rig.startLocal("TAG-RES");
      await rig.stopAndSettle(1, "Local");
    },
  },
  {
    name: "charging profile, not kept",
    setup: async (rig) => {
      await limit(rig);
      await rig.csms.settle();
    },
    goOn: async (rig) => {
      await composite(rig);
      await rig.csms.settle();
    },
    difference: {
      why: "a restart does not keep charging profiles: the restored station has no limit",
      // Without a profile 1.6 refuses the schedule and 2.0.1 answers without one.
      lines: (straight) => {
        const is16 = straight.some((l) =>
          l.includes('"connectorId":1,"duration"'),
        );
        return straight.map((l) =>
          l.includes('"k":"result"') && l.includes("3000")
            ? l.replace(
                /"p":\{.*\}\}$/,
                `"p":{"status":"${is16 ? "Rejected" : "Accepted"}"}}`,
              )
            : l,
        );
      },
    },
  },
  {
    name: "charging profile, kept",
    keep: { keepChargingProfiles: true },
    setup: async (rig) => {
      await limit(rig);
      await rig.csms.settle();
    },
    goOn: async (rig) => {
      await composite(rig);
      await rig.csms.settle();
    },
  },
  {
    name: "Relative TxProfile on a running session, kept",
    keep: { keepChargingProfiles: true },
    setup: async (rig) => {
      await statusTo(rig, OCPPStatus.Preparing);
      await rig.startLocal();
      await relativeTxProfile(rig);
      await rig.csms.settle();
      // the stop comes after the snapshot: half the first period has gone
      await new Promise((resolve) => setTimeout(resolve, 1500));
    },
    goOn: async (rig) => {
      const seen = await limitsAcrossTheChange(rig);
      await rig.stopAndSettle(1, "Local");
      return seen;
    },
  },
  {
    name: "messages waiting",
    setup: async (rig) => {
      await statusTo(rig, OCPPStatus.Preparing);
      await rig.startLocal();
      rig.csms.dropConnection();
      await rig.until(() => !rig.cp.isOnline(), "the connection to drop");
      rig.cp.stopTransaction(1, "Local" as never);
    },
    goOn: async (rig) => {
      await rig.reconnected(2);
      await rig.csms.settle();
    },
    onlyDelivered: ["StopTransaction", "TransactionEvent"],
  },
  {
    name: "messages waiting, station without a database",
    setup: async (rig) => {
      await statusTo(rig, OCPPStatus.Preparing);
      await rig.startLocal();
      rig.csms.dropConnection();
      await rig.until(() => !rig.cp.isOnline(), "the connection to drop");
      rig.cp.stopTransaction(1, "Local" as never);
    },
    goOn: async (rig) => {
      await rig.reconnected(2);
      await rig.csms.settle();
    },
    onlyDelivered: ["StopTransaction", "TransactionEvent"],
    withoutDatabase: true,
  },
];

const opened: BunSqliteDatabase[] = [];
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
  for (const db of opened.splice(0)) db.close();
});

const database = (): BunSqliteDatabase => {
  const db = BunSqliteDatabase.open(":memory:");
  opened.push(db);
  return db;
};

async function create(
  version: WireVersion,
  db: BunSqliteDatabase | null,
  noConnect = false,
) {
  const rig = await Rig.create({ version, database: db, noConnect });
  rigs.push(rig);
  return rig;
}

/** What the daemon does after it has built a station over a state database. */
function readBack(rig: Rig): void {
  const runtime = new StationRuntime(rig.cp);
  runtime.readBackConnectors();
  runtime.readBackEngine();
}

/** The calls of the station, one word each: the action, and for a status
 *  report the status and a code other than NoError. */
const calls = (rig: Rig, from: number, only?: readonly string[]): string[] =>
  rig.csms.frames
    .slice(from)
    .filter((f) => f.dir === "CP>" && f.kind === "call")
    .filter((f) => !only || only.includes(f.action ?? ""))
    .map((f) => {
      if (f.action !== "StatusNotification") return f.action ?? "?";
      const p = f.payload as {
        status?: string;
        connectorStatus?: string;
        errorCode?: string;
      };
      const code =
        p.errorCode && p.errorCode !== "NoError" ? `/${p.errorCode}` : "";
      return `StatusNotification(${p.status ?? p.connectorStatus}${code})`;
    });

const lines = (rig: Rig, from: number, only?: readonly string[]): string[] =>
  normalizeFrames(
    rig.csms.frames
      .slice(from)
      .filter(
        (f) => !only || (f.action !== undefined && only.includes(f.action)),
      ),
  );

for (const version of ["1.6", "2.0.1", "2.1"] as const) {
  describe(`a station restored from its snapshot goes on as the one that was not stopped (${version})`, () => {
    for (const scenario of scenarios) {
      test(
        scenario.name,
        async () => {
          // The run that was not interrupted.
          const own = () => (scenario.withoutDatabase ? null : database());
          const straight = await create(version, own());
          await scenario.setup(straight);
          const markStraight = straight.csms.mark();
          const seenStraight = await scenario.goOn(straight);
          if (scenario.name.startsWith("Relative")) {
            expect(seenStraight).toEqual([7000, 3000]);
          }
          await straight.csms.settle(400);
          const expected = lines(
            straight,
            markStraight,
            scenario.onlyDelivered,
          );
          expect(expected.length).toBeGreaterThan(0);

          // The run that is stopped in the middle.
          const first = await create(version, own());
          await scenario.setup(first);
          const snapshot = JSON.parse(
            JSON.stringify(first.cp.snapshot(true)),
          ) as ReturnType<typeof first.cp.snapshot>;
          await first.dispose();
          rigs.splice(rigs.indexOf(first), 1);

          const db = database();
          const store = new RepositoryStationStore(
            createChargePointRepositories(CP_ID, db),
            CP_ID,
          );
          const plan = planRestore(snapshot, OCPP_VERSION_STRING[version], {
            keepOpenSession: true,
            keepWaitingMessages: true,
            ...scenario.keep,
          });
          expect(plan.report.missingSecrets).toEqual([]);
          applyRestore(store, plan);

          const second = await create(version, db, true);
          readBack(second);
          const report = continueConnectors(second.cp, plan);

          // What was put back is what was snapshotted, but for what a restart
          // does not keep.
          const again = second.cp.snapshot(true);
          expect(again.connectors).toEqual(
            withoutErrors(snapshot.connectors, again.connectors),
          );
          expect(again.outbox).toEqual(snapshot.outbox);
          expect(again.engine).toEqual(snapshot.engine);
          // What a restart loses and was not asked for stays lost; what was
          // asked for is back, as the file had it.
          expect(again.station.reservations).toEqual(
            scenario.keep?.keepReservations
              ? snapshot.station.reservations
              : undefined,
          );
          expect(again.station.chargingProfiles).toEqual(
            scenario.keep?.keepChargingProfiles
              ? snapshot.station.chargingProfiles
              : undefined,
          );
          for (const name of [
            scenario.keep?.keepReservations && "reservations",
            scenario.keep?.keepChargingProfiles && "chargingProfiles",
          ]) {
            if (name) expect(report.notRestored).not.toContain(name);
          }

          await second.connectAndBoot();
          const markSecond = scenario.onlyDelivered ? 0 : second.csms.mark();
          const seenSecond = scenario.onlyDelivered
            ? undefined
            : await scenario.goOn(second);
          expect(seenSecond).toEqual(seenStraight);
          await second.csms.settle(400);
          const actual = lines(second, markSecond, scenario.onlyDelivered);
          const { difference } = scenario;
          if (!difference) {
            expect(actual).toEqual(expected);
          } else {
            if (difference.lines) {
              expect(actual).toEqual(difference.lines(expected));
            }
            if (difference.calls) {
              expect(calls(second, markSecond)).toEqual(
                difference.calls(calls(straight, markStraight), straight.is16),
              );
            }
          }
        },
        60_000,
      );
    }
  });
}

/** The snapshot's connectors with the error fields of the restored station
 *  (a restart does not keep them). */
function withoutErrors(
  original: SnapshotPart | null,
  restored: SnapshotPart | null,
): SnapshotPart | null {
  if (!original || !restored) return original;
  const data: Record<string, { runtime: unknown; error: unknown }> = {};
  const restoredData = restored.data as Record<string, { error: unknown }>;
  for (const [id, entry] of Object.entries(
    original.data as Record<string, { runtime: unknown; error: unknown }>,
  )) {
    data[id] = { ...entry, error: restoredData[id].error };
  }
  return { ...original, data };
}
