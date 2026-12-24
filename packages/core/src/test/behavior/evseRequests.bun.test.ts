// #628: the CSMS requests that name an EVSE, on a station whose EVSE 1 has
// connectors 1 and 2 and whose EVSE 2 has connector 3.
import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const transportOptions = {
  topology: {
    evses: [
      { connectors: [{ connectorType: "cCCS2" }, {}] },
      { connectors: [{}] },
    ],
  },
};

let run: BehaviorRun;
afterEach(() => run.dispose());

const statuses = (): string[] =>
  [...run.cp.connectors.values()].map((connector) => connector.status);
const answer = async (action: string, payload: object) => {
  const { payload: response } = await run.call(action, payload);
  await run.settle();
  return response as Record<string, unknown>;
};
const plugAndStart = async (id: number): Promise<void> => {
  run.cp.evPlugIn(id);
  await run.cp.startTransaction("TAG", id);
  await run.settle();
};
/** The statuses of `names` read through GetVariables: evse[.connector]. */
const variables = async (variable: string, ...names: string[]) => {
  const response = await answer("GetVariables", {
    getVariableData: names.map((name) => {
      const [id, connectorId] = name.split(".").map(Number);
      return {
        component: {
          name: connectorId ? "Connector" : "EVSE",
          evse: { id, ...(connectorId && { connectorId }) },
        },
        variable: { name: variable },
      };
    }),
  });
  return (
    response.getVariableResult as {
      attributeStatus: string;
      attributeValue?: string;
    }[]
  ).map((result) => result.attributeValue ?? result.attributeStatus);
};

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: requests that name an EVSE`, () => {
    const start = async (beforeConnect?: (cp: BehaviorRun["cp"]) => void) => {
      run = await runBehavior({
        version,
        connectors: 3,
        transportOptions,
        ...(beforeConnect && { beforeConnect }),
      });
    };

    test("the device model has the EVSE's state and each connector's own", async () => {
      await start();
      await plugAndStart(2);
      expect(
        await variables("AvailabilityState", "1", "1.1", "1.2", "2", "2.1"),
      ).toEqual([
        "Occupied",
        "Available",
        "Occupied",
        "Available",
        "Available",
      ]);
      await run.cp.removeConnector(2);
      expect(await variables("AvailabilityState", "1", "1.1", "1.2")).toEqual([
        "Available",
        "Available",
        "UnknownComponent",
      ]);
    });

    test("a connector has a ConnectorType where the topology declares one", async () => {
      await start();
      expect(await variables("ConnectorType", "1.1", "1.2", "2.1")).toEqual([
        "cCCS2",
        "UnknownVariable",
        "UnknownVariable",
      ]);
    });

    test("a report lists every connector of the EVSE", async () => {
      await start();
      await answer("GetReport", {
        requestId: 1,
        componentVariable: [{ component: { name: "Connector" } }],
      });
      const listed = run
        .callsOf("NotifyReport")
        .flatMap(
          ({ payload }) =>
            (
              payload as {
                reportData: { component: object; variable: object }[];
              }
            ).reportData,
        )
        .map(({ component, variable }) => ({ ...component, ...variable }));
      const at = (id: number, connectorId: number, name: string) => ({
        evse: { id, connectorId },
        name,
      });
      expect(listed).toEqual([
        at(1, 1, "AvailabilityState"),
        at(1, 2, "AvailabilityState"),
        at(1, 1, "ConnectorType"),
        at(2, 1, "AvailabilityState"),
      ]);
    });

    test("Reset of an EVSE stops its transaction, whichever connector has it", async () => {
      await start();
      await plugAndStart(2);
      await plugAndStart(3);
      expect(await answer("Reset", { type: "Immediate", evseId: 1 })).toEqual({
        status: "Accepted",
      });
      expect(run.cp.getConnector(2)!.hasRunningTransaction).toBe(false);
      expect(run.cp.getConnector(3)!.hasRunningTransaction).toBe(true);
      expect(
        run
          .callsOf("StatusNotification")
          .map(({ payload }) => payload as Record<string, unknown>)
          .filter((p) => p.connectorStatus === "Unavailable")
          .map(({ evseId, connectorId }) => [evseId, connectorId]),
      ).toEqual([
        [1, 1],
        [1, 2],
      ]);
      expect(await answer("Reset", { type: "Immediate", evseId: 3 })).toEqual({
        status: "Rejected",
      });
    });

    test("Reset OnIdle of an EVSE waits for the transaction of any of its connectors", async () => {
      await start();
      await plugAndStart(2);
      expect(await answer("Reset", { type: "OnIdle", evseId: 1 })).toEqual({
        status: "Scheduled",
      });
      const resets = () =>
        run
          .callsOf("StatusNotification")
          .filter(
            ({ payload }) =>
              (payload as { connectorStatus: string }).connectorStatus ===
              "Unavailable",
          ).length;
      expect(resets()).toBe(0);
      run.cp.stopTransaction(2);
      await run.settle();
      expect(resets()).toBe(2);
    });

    test("MeterValues are of the EVSE: one message, from the connector in use", async () => {
      await start();
      run.cp.evPlugIn(2);
      run.cp.getConnector(2)!.meterValue = 1234;
      const trigger = async (evse?: object) => {
        const before = run.callsOf("MeterValues").length;
        await answer("TriggerMessage", {
          requestedMessage: "MeterValues",
          ...(evse && { evse }),
        });
        return run
          .callsOf("MeterValues")
          .slice(before)
          .map(({ payload }) => {
            const { evseId, meterValue } = payload as {
              evseId: number;
              meterValue: { sampledValue: { value: number }[] }[];
            };
            return [evseId, meterValue[0]!.sampledValue[0]!.value];
          });
      };
      expect(await trigger({ id: 1 })).toEqual([[1, 1234]]);
      expect(await trigger()).toEqual([
        [1, 1234],
        [2, 0],
      ]);
      expect(await trigger({ id: 1, connectorId: 1 })).toEqual([[1, 0]]);
    });

    test("CustomerInformation names the EVSE of a running transaction", async () => {
      await start();
      await plugAndStart(3);
      await answer("CustomerInformation", {
        requestId: 1,
        report: true,
        clear: false,
        idToken: { idToken: "TAG", type: "ISO14443" },
      });
      expect(
        run
          .callsOf("NotifyCustomerInformation")
          .map(({ payload }) => (payload as { data: string }).data)
          .join(""),
      ).toContain("Running transaction of TAG on EVSE 2");
    });

    test("an idToken presented first starts at the connector the cable goes into", async () => {
      await start((cp) =>
        cp.configuration.applyChange("TxStartPoint", "EVConnected"),
      );
      await answer("RequestStartTransaction", {
        idToken: { idToken: "TAG", type: "ISO14443" },
        remoteStartId: 7,
        evseId: 1,
      });
      expect(run.callsOf("TransactionEvent")).toEqual([]);
      run.cp.evPlugIn(2);
      await run.settle();
      expect(statuses()[0]).toBe("Available");
      expect(run.cp.getConnector(2)!.hasRunningTransaction).toBe(true);
      expect(run.cp.getConnector(2)!.transaction!.tagId).toBe("TAG");
    });
  });
}
