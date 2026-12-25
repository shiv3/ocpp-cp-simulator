// What an idle connector reports after an accepted boot. With a cable in it is
// Preparing (1.6 §4.9 A2), Occupied on 2.x, not Available. EVSE 1 has
// connectors 1 and 2, EVSE 2 has connector 3.
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { StationRuntime } from "../../cp/infrastructure/charge-point/StationRuntime";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const TOPOLOGY = { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] };
const FUTURE = "2099-01-01T00:00:00.000Z";
const [free, away] = ["Available", "Unavailable"];

let run: BehaviorRun;
let db: BunSqliteDatabase | undefined;
afterEach(async () => {
  await run.dispose();
  db?.close();
  db = undefined;
});

/** The status last reported for connectors 1 to 3 from frame `from` on. */
const reported = (from: number): string[] => {
  const last = new Map<string, string>();
  for (const { dir, action, payload } of run.csms.frames.slice(from)) {
    if (dir !== "CP>" || action !== "StatusNotification") continue;
    const p = payload as Record<string, string | number>;
    if (p.connectorId === 0) continue;
    last.set(
      `${p.evseId ?? ""}.${p.connectorId}`,
      String(p.status ?? p.connectorStatus),
    );
  }
  return [...last.keys()].sort().map((key) => last.get(key)!);
};

for (const version of ["1.6", "2.0.1", "2.1"] as const) {
  const is16 = version === "1.6";
  const plugged = is16 ? "Preparing" : "Occupied";
  // 1.6 shows the other connector of an EVSE in use as Unavailable.
  const beside = is16 ? away : free;

  describe(`${version}: an idle connector after the boot`, () => {
    const start = async (grouped: boolean) => {
      db ??= BunSqliteDatabase.open(":memory:");
      run = await runBehavior({
        version,
        connectors: 3,
        database: db,
        transportOptions: grouped ? { topology: TOPOLOGY } : {},
        beforeConnect: (cp) => new StationRuntime(cp).readBackConnectors(),
      });
    };
    /** The station restarts over its rows, stored as the daemon stores them. */
    const restart = async (grouped: boolean) => {
      for (const [connectorId, connector] of run.cp.connectors) {
        run.cp.stationStore.changed({
          slice: "connector",
          connectorId,
          runtime: { ...connector.snapshotRuntime(), scenarioPosition: null },
        });
      }
      await run.dispose();
      await start(grouped);
      return reported(0);
    };
    const bootAgain = async () => {
      const from = run.csms.frames.length;
      run.cp.boot();
      await run.settle();
      return reported(from);
    };
    const reserve = () =>
      run.call(
        "ReserveNow",
        is16
          ? {
              connectorId: 1,
              expiryDate: FUTURE,
              idTag: "TAG",
              reservationId: 1,
            }
          : {
              id: 1,
              expiryDateTime: FUTURE,
              idToken: { idToken: "TAG", type: "ISO14443" },
              evseId: 1,
            },
      );

    test("is Available without a cable, and shows a cable that is in", async () => {
      await start(false);
      expect(await restart(false)).toEqual([free, free, free]);
      run.cp.evPlugIn(2);
      expect(await restart(false)).toEqual([free, plugged, free]);
      expect(await bootAgain()).toEqual([free, plugged, free]);
    });

    test("shows the cable on an EVSE with several connectors", async () => {
      await start(true);
      run.cp.evPlugIn(2);
      expect(await restart(true)).toEqual([beside, plugged, free]);
      expect(await bootAgain()).toEqual([beside, plugged, free]);
    });

    test("stays Unavailable on an Inoperative station", async () => {
      await start(true);
      run.cp.evPlugIn(1);
      await run.call(
        "ChangeAvailability",
        is16
          ? { connectorId: 0, type: "Inoperative" }
          : { operationalStatus: "Inoperative" },
      );
      await run.settle();
      expect(await restart(true)).toEqual([away, away, away]);
    });

    test("shows the cable when it was Faulted, as a boot has always cleared the fault", async () => {
      await start(false);
      run.cp.evPlugIn(1);
      run.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      expect(await restart(false)).toEqual([plugged, free, free]);
    });

    test("stays Reserved while its reservation lasts, which a restart does not keep", async () => {
      await start(true);
      await reserve();
      await run.settle();
      run.cp.evPlugIn(1);
      await run.settle();
      // 2.x reserves the EVSE: all of its connectors report it (H01.FR.23).
      const other = is16 ? away : "Reserved";
      expect(await bootAgain()).toEqual(["Reserved", other, free]);
      expect(await restart(true)).toEqual([plugged, beside, free]);
    });
  });
}
