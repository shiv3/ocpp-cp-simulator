// #<issue> OCPP 2.x G03/G04 Note 1: the Charging Station, its EVSEs and its
// connectors have separate availability states. A station-wide
// ChangeAvailability changes the station's state; it does not overwrite what
// was set on an EVSE or connector, and it leaves a Faulted connector Faulted:
// G04.FR.07 (only operative, i.e. not Faulted, EVSEs and connectors become
// Unavailable), G04.FR.08 (Operative reverts every EVSE and connector to its
// original status), G04.FR.09 (persistent across a reboot).
import { afterEach, describe, expect, test } from "bun:test";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
let db: BunSqliteDatabase | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
  db?.close();
  db = undefined;
});

const reply = (frame: { payload: unknown }) =>
  (frame.payload as { status?: string }).status;

const station = (operationalStatus: "Operative" | "Inoperative") => ({
  operationalStatus,
});
const evse = (id: number, operationalStatus: "Operative" | "Inoperative") => ({
  operationalStatus,
  evse: { id },
});

/** The connector statuses StatusNotification reported for an EVSE since `from`. */
function reported(r: BehaviorRun, evseId: number, from: number): string[] {
  return r
    .callsOf("StatusNotification")
    .slice(from)
    .filter((f) => (f.payload as { evseId?: number }).evseId === evseId)
    .map((f) => (f.payload as { connectorStatus: string }).connectorStatus);
}

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`station-wide ChangeAvailability keeps the EVSE and connector states (${version})`, () => {
    test("an EVSE set Inoperative stays Unavailable when the station comes back (Note 1, G04.FR.08)", async () => {
      run = await runBehavior({ version, connectors: 2 });
      expect(reply(await run.call("ChangeAvailability", evse(1, "Inoperative")))).toBe("Accepted");
      expect(reply(await run.call("ChangeAvailability", station("Inoperative")))).toBe("Accepted");
      expect(run.cp.getConnector(2)?.status).toBe(OCPPStatus.Unavailable);
      const before = run.callsOf("StatusNotification").length;

      expect(reply(await run.call("ChangeAvailability", station("Operative")))).toBe("Accepted");
      expect(run.cp.getConnector(2)?.status).toBe(OCPPStatus.Available);
      expect(reported(run, 2, before)).toEqual(["Available"]);
      // EVSE 1 keeps its own Inoperative and reports it.
      expect(run.cp.getConnector(1)?.availability).toBe("Inoperative");
      expect(run.cp.getConnector(1)?.status).toBe(OCPPStatus.Unavailable);
      expect(reported(run, 1, before)).toEqual(["Unavailable"]);

      // Its own Operative gives it back.
      expect(reply(await run.call("ChangeAvailability", evse(1, "Operative")))).toBe("Accepted");
      expect(run.cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
    });

    test("a station-wide Operative does not lift an EVSE's Inoperative (Note 1, G04.FR.04)", async () => {
      run = await runBehavior({ version, connectors: 2 });
      expect(reply(await run.call("ChangeAvailability", evse(1, "Inoperative")))).toBe("Accepted");
      const before = run.callsOf("StatusNotification").length;
      expect(reply(await run.call("ChangeAvailability", station("Operative")))).toBe("Accepted");
      expect(run.cp.getConnector(1)?.availability).toBe("Inoperative");
      expect(reported(run, 1, before)).toEqual(["Unavailable"]);
    });

    test("a Faulted connector stays Faulted through Inoperative and Operative (G04.FR.07/08)", async () => {
      run = await runBehavior({ version, connectors: 2 });
      run.cp.updateConnectorStatus(1, OCPPStatus.Faulted);
      await run.settle();
      const before = run.callsOf("StatusNotification").length;

      expect(reply(await run.call("ChangeAvailability", station("Inoperative")))).toBe("Accepted");
      expect(run.cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);
      expect(run.cp.getConnector(2)?.status).toBe(OCPPStatus.Unavailable);
      expect(reply(await run.call("ChangeAvailability", station("Operative")))).toBe("Accepted");
      expect(run.cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);
      expect(run.cp.getConnector(2)?.status).toBe(OCPPStatus.Available);
      expect(reported(run, 1, before)).toEqual([]);
      expect(reported(run, 2, before)).toEqual(["Unavailable", "Available"]);
    });

    test("the states survive a restart (G03.FR.08, G04.FR.09)", async () => {
      db = BunSqliteDatabase.open(":memory:");
      run = await runBehavior({ version, connectors: 2, database: db });
      expect(reply(await run.call("ChangeAvailability", evse(1, "Inoperative")))).toBe("Accepted");
      expect(reply(await run.call("ChangeAvailability", station("Inoperative")))).toBe("Accepted");
      await run.dispose();

      run = await runBehavior({ version, connectors: 2, database: db });
      // Still Inoperative as a whole (TC_G_21_CS).
      for (const id of [1, 2]) {
        expect(run.cp.getConnector(id)?.status).toBe(OCPPStatus.Unavailable);
      }
      expect(reply(await run.call("ChangeAvailability", station("Operative")))).toBe("Accepted");
      expect(run.cp.getConnector(2)?.status).toBe(OCPPStatus.Available);
      expect(run.cp.getConnector(1)?.status).toBe(OCPPStatus.Unavailable);
    });
  });
}
