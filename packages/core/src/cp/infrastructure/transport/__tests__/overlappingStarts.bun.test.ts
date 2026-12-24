import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callsOf,
} from "./stationHarness";

/**
 * A start that waits for an authorization holds its connector
 * (`pendingStart`): nobody else starts there meanwhile. When the answer is in,
 * the guards look at the connector as it is by then.
 */
let csms: MockCsms;
let stopAnswering: () => void;
let cp: ChargePoint;

async function station(version: string, connectors = 1): Promise<void> {
  cp = await bootedChargePoint(csms, `CP-E01-${version}`, version, {
    connectors,
  });
}

async function ask(action: string, payload: object): Promise<unknown> {
  const id = `ask-${action}-${JSON.stringify(payload)}`;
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

beforeEach(() => {
  csms = startMockCsms();
  stopAnswering = answerEverythingElse(csms, ["Authorize"]);
});

afterEach(async () => {
  stopAnswering();
  cp.disconnect();
  await csms.stop();
});

describe("OCPP 1.6 starts that overlap in the Authorize wait", () => {
  it("refuses a second local start and asks for its tag no authorization", async () => {
    await station("OCPP-1.6J");
    const first = cp.startTransaction("TAG-A", 1);
    expect(await cp.startTransaction("TAG-B", 1)).toEqual({ started: false });
    accept((await csms.waitForCall("Authorize")).messageId);
    expect(await first).toEqual({ started: true });
    await settle();
    expect(callsOf(csms, "Authorize")).toHaveLength(1);
    expect(callsOf(csms, "StartTransaction").map((f) => f[3])).toMatchObject([
      { idTag: "TAG-A" },
    ]);
  });

  it("rejects a remote start, and one that names no connector goes elsewhere", async () => {
    await station("OCPP-1.6J", 2);
    const local = cp.startTransaction("TAG-A", 1);
    const auth = await csms.waitForCall("Authorize");
    expect(
      await ask("RemoteStartTransaction", { idTag: "TAG-B", connectorId: 1 }),
    ).toEqual({ status: "Rejected" });
    expect(await ask("RemoteStartTransaction", { idTag: "TAG-C" })).toEqual({
      status: "Accepted",
    });
    expect(cp.getConnector(2)!.transaction?.tagId).toBe("TAG-C");
    accept(auth.messageId);
    expect(await local).toEqual({ started: true });
    expect(cp.getConnector(1)!.transaction?.tagId).toBe("TAG-A");
  });

  it("holds the connector for a remote start that authorizes first", async () => {
    await station("OCPP-1.6J");
    cp.configuration.applyChange("AuthorizeRemoteTxRequests", "true");
    await ask("RemoteStartTransaction", { idTag: "TAG-A", connectorId: 1 });
    const auth = await csms.waitForCall("Authorize");
    expect(await cp.startTransaction("TAG-B", 1)).toEqual({ started: false });
    accept(auth.messageId);
    await csms.waitForCall("StartTransaction");
    expect(cp.getConnector(1)!.transaction?.tagId).toBe("TAG-A");
  });

  it("gives the connector back when the authorization is refused", async () => {
    await station("OCPP-1.6J");
    const denied = cp.startTransaction("TAG-A", 1);
    csms.replyCallResult((await csms.waitForCall("Authorize")).messageId, {
      idTagInfo: { status: "Blocked" },
    });
    expect(await denied).toEqual({ started: false, denialStatus: "Blocked" });
    const next = await cp.startTransaction("TAG-B", 1, undefined, undefined, {
      triggerReason: "RemoteStart",
    });
    expect(next).toEqual({ started: true });
  });

  it.each([
    [
      "made Inoperative",
      () => (cp.getConnector(1)!.availability = "Inoperative"),
    ],
    ["that failed", () => cp.updateConnectorStatus(1, OCPPStatus.Faulted)],
  ])(
    "does not start on a connector %s during the wait",
    async (_why, change) => {
      await station("OCPP-1.6J");
      const start = cp.startTransaction("TAG-A", 1);
      const auth = await csms.waitForCall("Authorize");
      change();
      accept(auth.messageId);
      expect(await start).toEqual({ started: false });
      expect(cp.getConnector(1)!.transaction).toBeNull();
      await settle();
      expect(callsOf(csms, "StartTransaction")).toEqual([]);
    },
  );

  it("does not start remotely on a connector that failed during the wait", async () => {
    await station("OCPP-1.6J");
    cp.configuration.applyChange("AuthorizeRemoteTxRequests", "true");
    await ask("RemoteStartTransaction", { idTag: "TAG-A", connectorId: 1 });
    const auth = await csms.waitForCall("Authorize");
    cp.updateConnectorStatus(1, OCPPStatus.Faulted);
    accept(auth.messageId);
    await settle();
    expect(cp.getConnector(1)!.transaction).toBeNull();
    expect(callsOf(csms, "StartTransaction")).toEqual([]);
    expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Faulted);
  });
});

describe("OCPP 2.0.1 starts that overlap in the Authorize wait", () => {
  it("rejects a RequestStartTransaction for the EVSE", async () => {
    await station("OCPP-2.0.1");
    const local = cp.startTransaction("TAG-A", 1);
    const auth = await csms.waitForCall("Authorize");
    expect(
      await ask("RequestStartTransaction", {
        evseId: 1,
        remoteStartId: 1,
        idToken: { idToken: "TAG-B", type: "ISO14443" },
      }),
    ).toMatchObject({
      status: "Rejected",
      statusInfo: { reasonCode: "TxInProgress" },
    });
    accept(auth.messageId);
    expect(await local).toEqual({ started: true });
  });

  it("does not replace the transaction the cable started during the wait", async () => {
    await station("OCPP-2.0.1");
    const start = cp.startTransaction("TAG-A", 1);
    const auth = await csms.waitForCall("Authorize");
    cp.configuration.applyChange("TxStartPoint", "Authorized,EVConnected");
    cp.evPlugIn(1);
    const { sessionId } = cp.getConnector(1)!.transaction!;
    accept(auth.messageId);
    expect(await start).toEqual({ started: false });
    expect(cp.getConnector(1)!.transaction).toMatchObject({
      sessionId,
      awaitingAuthorization: true,
    });
  });
});
