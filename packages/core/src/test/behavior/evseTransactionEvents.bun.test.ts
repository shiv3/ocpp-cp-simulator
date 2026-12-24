// #628: `TransactionEvent.evse` on a station whose EVSE 1 has connectors 1 and 2
// and whose EVSE 2 has connector 3. The event names the connector of its own
// transaction (2.0.1 E01.FR.16), also when it goes out later: sent again
// (E13), after a lost connection (E11), or by the station that restarted. By then
// another connector of the EVSE is in use.
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { StationRuntime } from "../../cp/infrastructure/charge-point/StationRuntime";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const transportOptions = {
  topology: { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] },
};
const FIRST = { id: 1, connectorId: 1 };
const SECOND = { id: 1, connectorId: 2 };
const THIRD = { id: 2, connectorId: 1 };

interface Event {
  eventType: string;
  seqNo: number;
  offline?: boolean;
  transactionInfo: { transactionId: string };
  evse: { id: number; connectorId: number };
}

let run: BehaviorRun;
let db: BunSqliteDatabase | undefined;
afterEach(async () => {
  await run.dispose();
  db?.close();
  db = undefined;
});

const events = (from = 0): Event[] =>
  run
    .callsOf("TransactionEvent")
    .slice(from)
    .map((frame) => frame.payload as Event);
const start = async (connectorId: number) => {
  run.cp.evPlugIn(connectorId);
  await run.cp.startTransaction(`TAG-${connectorId}`, connectorId);
  await run.settle();
  run.cp.updateConnectorStatus(connectorId, OCPPStatus.Charging);
  await run.settle();
};
const stop = async (connectorId: number) => {
  run.cp.stopTransaction(connectorId);
  run.cp.evDisconnected(connectorId);
  await run.settle();
};

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: TransactionEvent.evse`, () => {
    const station = (database?: BunSqliteDatabase) =>
      runBehavior({ version, connectors: 3, transportOptions, database });

    test("every event of a transaction names its connector", async () => {
      run = await station();
      for (const connectorId of [1, 2, 3]) {
        const from = events().length;
        await start(connectorId);
        run.cp.setMeterValue(connectorId, 1000);
        await stop(connectorId);
        const sent = events(from);
        expect(sent[0].eventType).toBe("Started");
        expect(sent.at(-1)!.eventType).toBe("Ended");
        for (const { evse } of sent) {
          expect(evse).toEqual([FIRST, SECOND, THIRD][connectorId - 1]);
        }
      }
    });

    test("an event that is sent again is the same one", async () => {
      run = await station();
      run.cp.configuration.applyChange("TransactionMessageRetryInterval", "60");
      await start(2);
      let refused = 0;
      run.csms.responders.TransactionEvent = (payload) => {
        if (payload.eventType !== "Ended" || refused > 0) return {};
        refused += 1;
        return { error: { code: "InternalError", description: "" } };
      };
      await stop(2);
      const ended = () => events().filter((e) => e.eventType === "Ended");
      expect(ended()).toHaveLength(1);
      await start(1);
      expect(ended()).toHaveLength(1);
      await run.advanceInSteps(120_000, 10_000);
      expect(run.cp.getConnector(1)!.hasRunningTransaction).toBe(true);
      expect(ended()).toHaveLength(2);
      expect(ended()[1]).toEqual(ended()[0]);
      expect(ended()[1].evse).toEqual(SECOND);
    });

    for (const restart of [false, true]) {
      test(`the events of an outage name the connector each transaction was on${restart ? ", after a restart too" : ""}`, async () => {
        db = BunSqliteDatabase.open(":memory:");
        run = await station(db);
        await start(2);
        const { transactionId } = events()[0].transactionInfo;
        run.cp.configuration.applyChange("AllowOfflineTxForUnknownId", "true");
        run.cp.disconnect();
        await run.settle();
        await stop(2);
        await start(1);
        await start(3);
        if (restart) {
          await run.dispose();
          run = await station(db);
        } else {
          run.cp.connect();
        }
        await run.settle();
        const queued = run.csms.frames
          .filter((f) => f.dir === "CP>" && f.action === "TransactionEvent")
          .map((f) => f.payload as Event)
          .filter((e) => e.offline);
        const of = (connector: object) =>
          queued.filter(
            (e) => JSON.stringify(e.evse) === JSON.stringify(connector),
          );
        expect(of(SECOND).at(-1)).toMatchObject({
          eventType: "Ended",
          transactionInfo: { transactionId },
        });
        for (const e of of(SECOND)) {
          expect(e.transactionInfo.transactionId).toBe(transactionId);
        }
        expect(of(FIRST)[0].eventType).toBe("Started");
        expect(of(THIRD)[0].eventType).toBe("Started");
        expect(of(FIRST).length + of(SECOND).length + of(THIRD).length).toBe(
          queued.length,
        );
      });
    }

    test("a transaction that goes on after a restart keeps its connector", async () => {
      db = BunSqliteDatabase.open(":memory:");
      run = await station(db);
      await start(2);
      const { transactionId } = events()[0].transactionInfo;
      // The daemon keeps the row of each connector.
      run.cp.stationStore.changed({
        slice: "connector",
        connectorId: 2,
        runtime: {
          ...run.cp.getConnector(2)!.snapshotRuntime(),
          scenarioPosition: null,
        },
      });
      await run.dispose();
      run = await runBehavior({
        version,
        connectors: 3,
        transportOptions,
        database: db,
        beforeConnect: (cp) => new StationRuntime(cp).readBackConnectors(),
      });
      await stop(2);
      const ended = events().at(-1)!;
      expect(ended).toMatchObject({
        eventType: "Ended",
        transactionInfo: { transactionId },
        evse: SECOND,
      });
    });
  });
}
