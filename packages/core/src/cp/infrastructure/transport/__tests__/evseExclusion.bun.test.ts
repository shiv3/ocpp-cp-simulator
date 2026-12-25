import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { EvseBusyError } from "../../../domain/errors/EvseBusyError";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { createScenarioExecutorCallbacks } from "../../../application/scenario/ScenarioRuntime";
import {
  runBehavior,
  type BehaviorRun,
} from "../../../../test/behavior/runBehavior";
import { startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callsOf,
} from "./stationHarness";

/** EVSE 1 has connectors 1 and 2, EVSE 2 has connector 3 (#628): an EVSE serves
 *  one of its connectors at a time. */
const topology = {
  evses: [{ connectors: [{}, {}] }, { connectors: [{}] }],
};

let csms: MockCsms;
let stopAnswering: () => void;
let cp: ChargePoint;

async function station(version: string): Promise<void> {
  cp = await bootedChargePoint(csms, `CP-EVSE-${version}`, version, {
    connectors: 3,
    topology,
  });
}

let askCount = 0;
async function ask(action: string, payload: object): Promise<unknown> {
  // OCPP-J caps a message id at 36 characters (J16 §4.1.4, P4 §4.1.4).
  const id = `ask-${++askCount}`;
  csms.send([2, id, action, payload]);
  return (await csms.waitForFrame((f) => f[0] === 3 && f[1] === id))[2];
}

const accept = (messageId: string) =>
  csms.replyCallResult(
    messageId,
    cp.ocppVersion === "OCPP-1.6J"
      ? { idTagInfo: { status: "Accepted" } }
      : { idTokenInfo: { status: "Accepted" } },
  );

const statuses = () => [1, 2, 3].map((id) => cp.getConnector(id)!.status);
const { Available, Preparing, Unavailable, Reserved, Faulted } = OCPPStatus;

beforeEach(() => {
  csms = startMockCsms();
  stopAnswering = answerEverythingElse(csms, ["Authorize"]);
});

afterEach(async () => {
  stopAnswering();
  cp.disconnect();
  await csms.stop();
});

for (const version of ["OCPP-1.6J", "OCPP-2.0.1"]) {
  const v16 = version === "OCPP-1.6J";
  describe(`${version}: an EVSE serves one connector at a time`, () => {
    it("refuses a second cable and changes nothing", async () => {
      await station(version);
      cp.evPlugIn(1);
      expect(() => cp.evPlugIn(2)).toThrow(EvseBusyError);
      expect(cp.getConnector(2)!.evConnection).toBe("disconnected");
      cp.evPlugIn(3);
      expect(statuses()).toEqual([
        Preparing,
        v16 ? Unavailable : Available,
        Preparing,
      ]);
      cp.evDisconnected(1);
      expect(statuses()).toEqual([Available, Available, Preparing]);
      cp.evPlugIn(2);
      expect(statuses()[1]).toBe(Preparing);
    });

    it("refuses a start on the other connector, waiting or running", async () => {
      await station(version);
      const first = cp.startTransaction("TAG-A", 1);
      const asked = await csms.waitForCall("Authorize");
      const busy = { started: false, refusal: "evseBusy" } as const;
      expect(await cp.startTransaction("TAG-B", 2)).toEqual(busy);
      // A start that waits does not take the connector from anybody's view.
      expect(statuses()).toEqual([Available, Available, Available]);
      accept(asked.messageId);
      expect(await first).toMatchObject({ started: true });
      expect(await cp.startTransaction("TAG-B", 2)).toEqual(busy);
      expect(callsOf(csms, "Authorize")).toHaveLength(1);
    });

    it("refuses a start whose EVSE was taken while it waited", async () => {
      await station(version);
      const first = cp.startTransaction("TAG-A", 1);
      const asked = await csms.waitForCall("Authorize");
      cp.evPlugIn(2);
      accept(asked.messageId);
      expect(await first).toEqual({ started: false, refusal: "evseBusy" });
      expect(cp.getConnector(1)!.transaction).toBeNull();
    });

    it("answers a remote start and a reservation for the taken EVSE", async () => {
      await station(version);
      cp.evPlugIn(1);
      const expiry = "2099-01-01T00:00:00.000Z";
      if (v16) {
        expect(
          await ask("RemoteStartTransaction", { idTag: "R", connectorId: 2 }),
        ).toEqual({ status: "Rejected" });
        expect(
          await ask("ReserveNow", {
            connectorId: 2,
            expiryDate: expiry,
            idTag: "R",
            reservationId: 1,
          }),
        ).toEqual({ status: "Occupied" });
        return;
      }
      cp.evDisconnected(1);
      // The EVSE's session goes where the cable is.
      cp.evPlugIn(2);
      expect(
        await ask("RequestStartTransaction", {
          idToken: { idToken: "R", type: "ISO14443" },
          remoteStartId: 1,
          evseId: 1,
        }),
      ).toMatchObject({ status: "Accepted" });
    });

    it("ignores a status that would put both in use, unless it is forced", async () => {
      await station(version);
      cp.evPlugIn(1);
      cp.updateConnectorStatus(2, OCPPStatus.Charging);
      expect(statuses()[1]).toBe(v16 ? Unavailable : Available);
      cp.updateConnectorStatus(2, OCPPStatus.Charging, {
        allowInvalidTransition: true,
      });
      expect(statuses()[1]).toBe(OCPPStatus.Charging);
    });
  });
}

for (const version of ["1.6", "2.0.1"] as const) {
  const v16 = version === "1.6";
  /** What a neighbour that is free itself shows while the EVSE is in use. */
  const neighbour = v16 ? Unavailable : Available;

  describe(`${version}: what a connector has itself outlives the exclusion`, () => {
    let run: BehaviorRun;
    afterEach(() => run.dispose());
    const status = (id: number) => run.cp.getConnector(id)!.status;
    const start = async (beforeConnect?: (cp: ChargePoint) => void) => {
      run = await runBehavior({
        version,
        connectors: 3,
        transportOptions: { topology },
        ...(beforeConnect && { beforeConnect }),
      });
    };
    const makeInoperative = (id: number) =>
      run.call(
        "ChangeAvailability",
        v16
          ? { connectorId: id, type: "Inoperative" }
          : {
              operationalStatus: "Inoperative",
              evse: { id: 1, connectorId: id },
            },
      );

    it("is Available again after a transaction, and Inoperative or Faulted stay", async () => {
      await start();
      run.cp.evPlugIn(1);
      await run.cp.startTransaction("TAG", 1);
      await run.settle();
      expect(run.cp.getConnector(1)!.hasRunningTransaction).toBe(true);
      expect(status(2)).toBe(neighbour);
      run.cp.stopTransaction(1);
      await run.advance(5_000);
      run.cp.evDisconnected(1);
      expect([status(1), status(2)]).toEqual([Available, Available]);

      await run.cp.startTransaction("TAG", 1);
      await makeInoperative(2);
      await run.settle();
      expect(status(2)).toBe(Unavailable);
      run.cp.stopTransaction(1);
      await run.advance(5_000);
      run.cp.evDisconnected(1);
      expect([status(1), status(2)]).toEqual([Available, Unavailable]);
      expect(run.cp.getConnector(2)!.availability).toBe("Inoperative");
    });

    it("keeps a fault that came while the EVSE was in use", async () => {
      await start();
      run.cp.evPlugIn(1);
      run.cp.updateConnectorStatus(2, Faulted);
      run.cp.evDisconnected(1);
      expect([status(1), status(2)]).toEqual([Available, Faulted]);
    });

    for (const order of [
      [1, 2, 3],
      [2, 1, 3],
    ]) {
      it(`holds over a restart in a transaction (restored in the order ${order.join(", ")})`, async () => {
        await start();
        run.cp.evPlugIn(1);
        await run.cp.startTransaction("TAG", 1);
        await run.settle();
        const rows = new Map(
          order.map((id) => [
            id,
            JSON.stringify(run.cp.getConnector(id)!.snapshotRuntime()),
          ]),
        );
        await run.dispose();

        const heard: number[] = [];
        await start((next) => {
          next.events.on("connectorStatusChange", (e) =>
            heard.push(e.connectorId),
          );
          for (const id of order) {
            next
              .getConnector(id)!
              .restoreRuntimeSnapshot(JSON.parse(rows.get(id)!));
          }
          // A restore is silent, for the other connector too.
          expect(heard).toEqual([]);
        });
        expect(run.cp.getConnector(1)!.hasRunningTransaction).toBe(true);
        expect(status(2)).toBe(neighbour);
        // The boot reports the connector as it is.
        expect(heard.filter((id) => id === 2)).toHaveLength(1);
        expect(() => run.cp.evPlugIn(2)).toThrow(EvseBusyError);
        expect(await run.cp.startTransaction("TAG-B", 2)).toMatchObject({
          refusal: "evseBusy",
        });
        run.cp.stopTransaction(1);
        await run.advance(5_000);
        run.cp.evDisconnected(1);
        expect([status(1), status(2)]).toEqual([Available, Available]);
      });
    }

    it("a scenario on the other connector starts nothing and says why", async () => {
      await start();
      run.cp.evPlugIn(1);
      const callbacks = createScenarioExecutorCallbacks({
        chargePoint: run.cp,
        connector: run.cp.getConnector(2)!,
      });
      await expect(callbacks.onConnectorPlug!("plugin")).rejects.toThrow(
        "evseBusy",
      );
      // The Transaction node logs the reason and goes on.
      expect(await callbacks.onStartTransaction!("TAG")).toEqual({
        started: false,
        refusal: "evseBusy",
      });
      expect(run.cp.getConnector(2)!.transaction).toBeNull();
    });
  });
}

describe("a station without a topology", () => {
  it("lets every connector work by itself, with no event for the others", async () => {
    const run = await runBehavior({ version: "1.6", connectors: 2 });
    try {
      const heard: number[] = [];
      run.cp.events.on("connectorStatusChange", (e) =>
        heard.push(e.connectorId),
      );
      await run.cp.startTransaction("TAG", 1);
      await run.settle();
      expect(new Set(heard)).toEqual(new Set([1]));
      expect(await run.cp.startTransaction("TAG-2", 2)).toMatchObject({
        started: true,
      });
    } finally {
      await run.dispose();
    }
  });
});

describe("OCPP 1.6: the other connector of an EVSE in use", () => {
  const reported = (connectorId: number) =>
    callsOf(csms, "StatusNotification")
      .map((frame) => frame[3] as { connectorId: number; status: string })
      .filter((payload) => payload.connectorId === connectorId)
      .map((payload) => payload.status);

  it("is reported Unavailable once, and Available when the EVSE is free", async () => {
    await station("OCPP-1.6J");
    // The boot reports each connector.
    await csms.waitForFrame(() => reported(3).length > 0);
    const before = reported(2).length;
    cp.evPlugIn(1);
    cp.updateConnectorStatus(1, OCPPStatus.Charging);
    cp.updateConnectorStatus(1, OCPPStatus.Finishing);
    cp.evDisconnected(1);
    await csms.waitForFrame(() => reported(2).length >= before + 2);
    expect(reported(2).slice(before)).toEqual(["Unavailable", "Available"]);
  });

  it("reports its fault's error code until the fault ends, whatever the EVSE does", async () => {
    await station("OCPP-1.6J");
    const reported = () =>
      callsOf(csms, "StatusNotification")
        .map((call) => call[3] as Record<string, unknown>)
        .filter(({ connectorId }) => connectorId === 2)
        .map(({ status, errorCode }) => [status, errorCode]);
    const fault = (): void => {
      cp.getConnector(2)!.currentErrorCode = "GroundFailure";
      cp.updateConnectorStatus(2, Faulted);
    };
    cp.evPlugIn(1);
    fault();
    // The fault ends while connector 1 is in use, then the EVSE is free.
    cp.updateConnectorStatus(2, Available);
    cp.evDisconnected(1);
    // This time the EVSE is taken and free again during the fault.
    fault();
    cp.evPlugIn(1);
    cp.evDisconnected(1);
    expect(statuses()[1]).toBe(Faulted);
    expect(cp.getConnector(2)!.currentErrorCode).toBe("GroundFailure");
    cp.updateConnectorStatus(2, Available);
    cp.evPlugIn(1);
    await csms.waitForFrame(() => reported().length >= 8);
    expect(reported()).toEqual([
      [Available, "NoError"], // the boot
      [Unavailable, "NoError"],
      [Faulted, "GroundFailure"],
      [Unavailable, "NoError"],
      [Available, "NoError"],
      [Faulted, "GroundFailure"],
      [Available, "NoError"],
      [Unavailable, "NoError"],
    ]);
  });

  it("keeps a fault, a reservation and an Inoperative that it has itself", async () => {
    await station("OCPP-1.6J");
    cp.updateConnectorStatus(2, Faulted);
    cp.evPlugIn(1);
    expect(statuses()[1]).toBe(Faulted);
    cp.updateConnectorStatus(2, Available);
    expect(statuses()[1]).toBe(Unavailable);
    cp.evDisconnected(1);
    cp.updateConnectorStatus(2, Reserved);
    cp.evPlugIn(1);
    expect(statuses()[1]).toBe(Reserved);
    cp.updateConnectorStatus(2, Available);
    await ask("ChangeAvailability", { connectorId: 2, type: "Inoperative" });
    cp.evDisconnected(1);
    expect(statuses()).toEqual([Available, Unavailable, Available]);
  });
});
