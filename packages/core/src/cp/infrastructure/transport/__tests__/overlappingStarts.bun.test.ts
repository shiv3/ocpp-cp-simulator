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
    expect(await cp.startTransaction("TAG-B", 1)).toEqual({
      started: false,
      refusal: "starting",
    });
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
    expect(await cp.startTransaction("TAG-B", 1)).toEqual({
      started: false,
      refusal: "starting",
    });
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
      "inoperative" as const,
      (): unknown => (cp.getConnector(1)!.availability = "Inoperative"),
    ],
    [
      "that failed",
      "faulted" as const,
      () => cp.updateConnectorStatus(1, OCPPStatus.Faulted),
    ],
  ])(
    "does not start on a connector %s during the wait",
    async (_why, refusal, change) => {
      await station("OCPP-1.6J");
      const start = cp.startTransaction("TAG-A", 1);
      const auth = await csms.waitForCall("Authorize");
      change();
      accept(auth.messageId);
      expect(await start).toEqual({ started: false, refusal });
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

  it("joins the transaction the cable started during the wait", async () => {
    await station("OCPP-2.0.1");
    const start = cp.startTransaction("TAG-A", 1);
    const auth = await csms.waitForCall("Authorize");
    cp.configuration.applyChange("TxStartPoint", "Authorized,EVConnected");
    cp.evPlugIn(1);
    const { sessionId } = cp.getConnector(1)!.transaction!;
    accept(auth.messageId);
    expect(await start).toEqual({ started: true });
    expect(cp.getConnector(1)!.transaction).toMatchObject({
      sessionId,
      tagId: "TAG-A",
      awaitingAuthorization: false,
    });
  });
});

describe("a start that waits for its authorization and is overtaken", () => {
  const starts = () => callsOf(csms, "StartTransaction");
  const events = () => callsOf(csms, "TransactionEvent");

  /** Cancelled: whatever is answered, nothing starts, and the connector is
   *  free for the next start. */
  async function endsCancelled(
    start: Promise<unknown>,
    messageId: string,
  ): Promise<void> {
    expect(cp.getConnector(1)!.record.pendingStart).toBeNull();
    accept(messageId);
    expect(await start).toEqual({ started: false, refusal: "cancelled" });
    await settle();
    expect(starts()).toEqual([]);
    expect(events()).toEqual([]);
    expect(cp.getConnector(1)!.transaction).toBeNull();
    expect(
      await cp.startTransaction("TAG-B", 1, undefined, undefined, {
        triggerReason: "RemoteStart",
      }),
    ).toEqual({ started: true });
  }

  it.each(["Soft", "Hard"])("is cancelled by a %s Reset", async (type) => {
    await station("OCPP-1.6J");
    // Without the cancellation the offline rules would start it on Hard.
    cp.configuration.applyChange("AllowOfflineTxForUnknownId", "true");
    const start = cp.startTransaction("TAG-A", 1);
    const { messageId } = await csms.waitForCall("Authorize");
    await ask("Reset", { type });
    await settle();
    await endsCancelled(start, messageId);
  });

  it.each([{ type: "Immediate" }, { type: "Immediate", evseId: 1 }])(
    "is cancelled by a 2.0.1 Reset %o",
    async (payload) => {
      await station("OCPP-2.0.1");
      const start = cp.startTransaction("TAG-A", 1);
      const { messageId } = await csms.waitForCall("Authorize");
      await ask("Reset", payload);
      await settle();
      await endsCancelled(start, messageId);
    },
  );

  it("is not cancelled by the reset of another EVSE", async () => {
    await station("OCPP-2.0.1", 2);
    const start = cp.startTransaction("TAG-A", 1);
    const { messageId } = await csms.waitForCall("Authorize");
    await ask("Reset", { type: "Immediate", evseId: 2 });
    await settle();
    accept(messageId);
    expect(await start).toEqual({ started: true });
  });

  it("is cancelled by a power loss", async () => {
    await station("OCPP-1.6J");
    cp.configuration.applyChange("AllowOfflineTxForUnknownId", "true");
    const start = cp.startTransaction("TAG-A", 1);
    await csms.waitForCall("Authorize");
    cp.powerLoss();
    expect(cp.getConnector(1)!.record.pendingStart).toBeNull();
    expect(await start).toEqual({ started: false, refusal: "cancelled" });
    expect(cp.getConnector(1)!.transaction).toBeNull();
  });

  it("starts nothing after a RemoteStartTransaction the reset overtook", async () => {
    await station("OCPP-1.6J");
    cp.configuration.applyChange("AuthorizeRemoteTxRequests", "true");
    await ask("RemoteStartTransaction", { idTag: "TAG-A", connectorId: 1 });
    const { messageId } = await csms.waitForCall("Authorize");
    await ask("Reset", { type: "Soft" });
    await settle();
    accept(messageId);
    await settle();
    expect(starts()).toEqual([]);
    expect(cp.getConnector(1)!.transaction).toBeNull();
    expect(cp.getConnector(1)!.record.pendingStart).toBeNull();
  });

  it.each([
    ["starts", "true", { started: true }],
    ["is refused", "false", { started: false, denialStatus: "Invalid" }],
  ])(
    "%s by the offline rules when the link is lost",
    async (_what, allowed, outcome) => {
      await station("OCPP-1.6J");
      cp.configuration.applyChange("AllowOfflineTxForUnknownId", allowed);
      const start = cp.startTransaction("TAG-A", 1);
      await csms.waitForCall("Authorize");
      expect(cp.getConnector(1)!.record.pendingStart).toEqual({
        tagId: "TAG-A",
      });
      // Not stored: a process that dies here restores a free connector.
      expect(JSON.stringify(cp.getConnector(1)!.snapshotRuntime())).not.toMatch(
        /TAG-A|pendingStart/,
      );
      cp.disconnect();
      expect(await start).toEqual(outcome);
      expect(cp.getConnector(1)!.record.pendingStart).toBeNull();
      expect(cp.getConnector(1)!.hasRunningTransaction).toBe(outcome.started);
    },
  );
});
