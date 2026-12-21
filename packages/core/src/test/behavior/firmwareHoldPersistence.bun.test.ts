// #1069: the firmware hold parks idle connectors Unavailable in memory only.
// A ChangeAvailability during the hold persists the availability of every
// connector, and what it saves for a held one must be what the CSMS set (or
// Operative when the CSMS never touched it), not the hold's Inoperative: the
// hold's state must not outlive the hold, e.g. across a restart. OCPP clause
// ids: 2.0.1 ed4 L01.FR.07, 1.6 §5.19, §5.2 (availability survives a reboot).
import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "@ocpp-cp-simulator/contracts/behavior";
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

const fw16 = {
  location: "http://fw.example/f.bin",
  retrieveDate: "2020-01-01T00:00:00.000Z",
};
const fw2 = {
  requestId: 1,
  firmware: {
    location: "https://fw.example/f.bin",
    retrieveDateTime: "2020-01-01T00:00:00.000Z",
  },
};
const reply = (frame: { payload: unknown }) =>
  (frame.payload as { status?: string }).status;

const cases = [
  {
    version: "1.6",
    params: {} as JsonObject,
    update: fw16,
    change: (connectorId: number, type: "Inoperative" | "Operative") => ({
      connectorId,
      type,
    }),
  },
  {
    version: "2.0.1",
    params: { train: true } as JsonObject,
    update: fw2,
    change: (evseId: number, type: "Inoperative" | "Operative") => ({
      operationalStatus: type,
      evse: { id: evseId },
    }),
  },
] as const;

for (const { version, params, update, change } of cases) {
  describe(`availability persisted during a firmware hold (${version})`, () => {
    /** Both idle connectors held, then `then` runs, then the station restarts. */
    async function holdChangeRestart(
      then: (r: BehaviorRun) => Promise<void>,
    ): Promise<BehaviorRun> {
      db = BunSqliteDatabase.open(":memory:");
      run = await runBehavior({ version, connectors: 2, database: db });
      run.cp.engine.activateBehavior(
        "default.firmware",
        { kind: "code", behaviorId: "test" },
        { ...params, stepMs: 1000, connectorsUnavailable: true },
      );
      await run.call("UpdateFirmware", update);
      await run.advance(2500); // held while installing
      for (const id of [1, 2]) {
        expect(run.cp.getConnector(id)?.availability).toBe("Inoperative");
        expect(run.cp.getConnector(id)?.status).toBe(OCPPStatus.Unavailable);
      }
      await then(run);
      // The station goes away in the middle of the hold and comes back.
      await run.dispose();
      run = await runBehavior({ version, connectors: 2, database: db });
      return run;
    }

    test("a ChangeAvailability on another connector does not persist the held one as Inoperative", async () => {
      const restarted = await holdChangeRestart(async (r) => {
        expect(
          reply(await r.call("ChangeAvailability", change(2, "Inoperative"))),
        ).toBe("Accepted");
      });
      // Connector 2 is what the CSMS set; connector 1 was only held.
      expect(restarted.cp.getConnector(2)?.availability).toBe("Inoperative");
      expect(restarted.cp.getConnector(1)?.availability).toBe("Operative");
      expect(restarted.cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
    });

    test("a ChangeAvailability on a held connector persists the CSMS's value", async () => {
      const restarted = await holdChangeRestart(async (r) => {
        expect(
          reply(await r.call("ChangeAvailability", change(2, "Operative"))),
        ).toBe("Accepted");
      });
      // The CSMS gave connector 2 back; connector 1 is still only held.
      expect(restarted.cp.getConnector(2)?.availability).toBe("Operative");
      expect(restarted.cp.getConnector(1)?.availability).toBe("Operative");
    });
  });
}
