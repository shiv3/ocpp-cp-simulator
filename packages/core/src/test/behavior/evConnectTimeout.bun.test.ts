// E03.FR.05: TxCtrlr.EVConnectionTimeOut ends a transaction the EV did not
// connect to in time. A cable that is in is an EV that connected, however long
// the transaction then waits for energy.
import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun;
afterEach(() => run.dispose());

const ended = () =>
  run
    .callsOf("TransactionEvent")
    .map((frame) => frame.payload as Record<string, never>)
    .filter((event) => event.eventType === "Ended");
const wait = async (seconds: number) => {
  await run.clock.advanceBy(seconds * 1000);
  await run.settle();
};

const STATIONS = [
  { name: "one connector per EVSE", transportOptions: {}, connectorId: 1 },
  {
    name: "second connector of an EVSE",
    transportOptions: { topology: { evses: [{ connectors: [{}, {}] }] } },
    connectorId: 2,
  },
];

for (const version of ["2.0.1", "2.1"] as const) {
  for (const { name, transportOptions, connectorId } of STATIONS) {
    describe(`${version}, ${name}: EVConnectionTimeOut`, () => {
      const station = async () => {
        run = await runBehavior({ version, connectors: 2, transportOptions });
        run.cp.configuration.applyChange("ConnectionTimeOut", "60");
      };
      const start = async () => {
        await run.cp.startTransaction("TAG", connectorId);
        await run.settle();
      };
      const running = () =>
        run.cp.getConnector(connectorId)!.hasRunningTransaction;

      test("a transaction started with the cable in goes on", async () => {
        await station();
        run.cp.evPlugIn(connectorId);
        await start();
        await wait(200);
        expect(ended()).toEqual([]);
        expect(running()).toBe(true);
      });

      test("a transaction the cable started is ended when no idToken comes", async () => {
        await station();
        run.cp.configuration.applyChange("TxStartPoint", "EVConnected");
        run.cp.evPlugIn(connectorId);
        await run.settle();
        expect(running()).toBe(true);
        await wait(61);
        expect(ended()).toMatchObject([
          {
            triggerReason: "EVConnectTimeout",
            transactionInfo: { stoppedReason: "Timeout" },
          },
        ]);
      });

      test("a transaction without a cable is ended", async () => {
        await station();
        await start();
        await wait(59);
        expect(ended()).toEqual([]);
        await wait(2);
        expect(ended()).toMatchObject([
          {
            triggerReason: "EVConnectTimeout",
            transactionInfo: { stoppedReason: "Timeout" },
            evse: { id: 1, connectorId },
          },
        ]);
        expect(running()).toBe(false);
      });

      test("a cable plugged in before the deadline stops it, also when it is unplugged later", async () => {
        await station();
        run.cp.configuration.applyChange(
          "StopTransactionOnEVSideDisconnect",
          "false",
        );
        await start();
        await wait(50);
        run.cp.evPlugIn(connectorId);
        await wait(200);
        run.cp.evDisconnected(connectorId);
        await wait(200);
        expect(ended()).toEqual([]);
        expect(running()).toBe(true);
      });
    });
  }
}
