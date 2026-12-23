// F05.FR.02: only an *authorized* ongoing transaction answers
// OngoingAuthorizedTransaction. With TxStartPoint EVConnected (#697) the
// cable starts a transaction that still waits for its idToken; an
// UnlockConnector then attempts the unlock and answers its result
// (F05.FR.04/05).
import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const reply = (frame: { payload: unknown }) =>
  (frame.payload as { status?: string }).status;

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`UnlockConnector and a transaction the cable started (${version})`, () => {
    test("a transaction waiting for its idToken does not block the unlock", async () => {
      run = await runBehavior({ version, connectors: 1 });
      const set = await run.call("SetVariables", {
        setVariableData: [
          {
            component: { name: "TxCtrlr" },
            variable: { name: "TxStartPoint" },
            attributeValue: "EVConnected",
          },
        ],
      });
      expect(
        (set.payload as { setVariableResult: { attributeStatus: string }[] })
          .setVariableResult[0]?.attributeStatus,
      ).toBe("Accepted");
      run.cp.evPlugIn(1);
      await run.settle();
      const tx = run.cp.getConnector(1)?.transaction;
      expect(tx?.awaitingAuthorization).toBe(true);
      expect(tx?.stopTime).toBeNull();

      expect(
        reply(
          await run.call("UnlockConnector", { evseId: 1, connectorId: 1 }),
        ),
      ).toBe("Unlocked");
    });
  });
}
