import { describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { BunSqliteDatabase } from "../../persistence/BunSqliteDatabase";
import { answerTo, type MockCsms, startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
} from "./stationHarness";

/**
 * OCPP 1.6 ChangeAvailability (§5.2, §4.9) for connectorId 0: the Central
 * System changes the charge point and every connector; a busy one and the
 * charge point itself wait for the transaction (Scheduled).
 */

let sentinels = 0;

/** Wait until every frame the station wrote so far has arrived. */
async function drainWire(cp: ChargePoint, csms: MockCsms): Promise<void> {
  const vendorId = `sentinel-avail-${++sentinels}`;
  void cp
    .sendOcppCall({ action: "DataTransfer", payload: { vendorId } })
    .catch(() => undefined);
  await csms.waitForFrame(
    (f) =>
      callOf("DataTransfer")(f) &&
      (f[3] as { vendorId?: string }).vendorId === vendorId,
  );
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** `connectorId:status` of every StatusNotification sent after `from`. */
function statusesSince(csms: MockCsms, from: number): string[] {
  return callsOf(csms, "StatusNotification")
    .slice(from)
    .map((f) => {
      const p = f[3] as { connectorId: number; status: string };
      return `${p.connectorId}:${p.status}`;
    });
}

/** A booted 1.6 station with a running transaction on connector 1. */
async function stationWithTransaction(id: string, connectors = 1) {
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, id, "OCPP-1.6J", { connectors });
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const stopAnswering = answerEverythingElse(csms, ["StartTransaction"]);
  void cp.startTransaction("TAG-AVAIL", 1);
  const start = await csms.waitForCall("StartTransaction");
  csms.replyCallResult(start.messageId, {
    transactionId: 4242,
    idTagInfo: { status: "Accepted" },
  });
  await until(
    () => cp.getConnector(1)?.transaction?.id === 4242,
    "the accepted transaction id",
  );
  await drainWire(cp, csms);
  return {
    csms,
    cp,
    async stop() {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    },
  };
}

async function changeAvailability(
  csms: MockCsms,
  messageId: string,
  connectorId: number,
  type: "Operative" | "Inoperative",
): Promise<unknown> {
  csms.send([2, messageId, "ChangeAvailability", { connectorId, type }]);
  const answer = await csms.waitForFrame(answerTo(messageId));
  return answer[2];
}

const statusOf = (cp: ChargePoint, id: number) =>
  id === 0 ? cp.status : cp.getConnector(id)?.status;

describe("OCPP 1.6 ChangeAvailability with connectorId 0", () => {
  it("changes the idle connectors now and the busy one and the charge point once the transaction ends", async () => {
    const s = await stationWithTransaction("CP16-AVAIL-F2", 2);
    try {
      const from = callsOf(s.csms, "StatusNotification").length;
      expect(
        await changeAvailability(s.csms, "avail-f2", 0, "Inoperative"),
      ).toEqual({ status: "Scheduled" });
      await drainWire(s.cp, s.csms);

      // The idle connector is changed at once; the busy one and the charge
      // point keep charging.
      expect(s.cp.getConnector(2)?.availability).toBe("Inoperative");
      expect(statusOf(s.cp, 2)).toBe(OCPPStatus.Unavailable);
      expect(s.cp.getConnector(1)?.availability).toBe("Operative");
      expect(statusOf(s.cp, 0)).toBe(OCPPStatus.Available);
      expect(statusesSince(s.csms, from)).toEqual(["2:Unavailable"]);

      s.cp.stopTransaction(1, "Local");
      await s.csms.waitForCall("StopTransaction");
      await drainWire(s.cp, s.csms);
      await drainWire(s.cp, s.csms);

      expect(s.cp.getConnector(1)?.availability).toBe("Inoperative");
      expect(statusOf(s.cp, 1)).toBe(OCPPStatus.Unavailable);
      expect(s.cp.connectorWiring.levels.station).toBe("Inoperative");
      expect(statusOf(s.cp, 0)).toBe(OCPPStatus.Unavailable);
      expect(statusesSince(s.csms, from).at(-1)).toBe("0:Unavailable");
    } finally {
      await s.stop();
    }
  });

  it("answers Accepted and changes everything at once when no transaction runs", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-AVAIL-IDLE", "OCPP-1.6J", {
      connectors: 2,
    });
    const stopAnswering = answerEverythingElse(csms, []);
    try {
      await drainWire(cp, csms);
      const from = callsOf(csms, "StatusNotification").length;
      expect(
        await changeAvailability(csms, "avail-idle", 0, "Inoperative"),
      ).toEqual({ status: "Accepted" });
      await drainWire(cp, csms);

      expect(cp.connectorWiring.levels.station).toBe("Inoperative");
      expect(statusesSince(csms, from)).toEqual([
        "0:Unavailable",
        "1:Unavailable",
        "2:Unavailable",
      ]);
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });
});

describe("OCPP 1.6 Accepted boot after ChangeAvailability(0, Inoperative)", () => {
  it("reports connector 0 Unavailable, not Available (§4.9)", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP16-AVAIL-F3", "OCPP-1.6J");
    const stopAnswering = answerEverythingElse(csms, []);
    try {
      await drainWire(cp, csms);
      expect(
        await changeAvailability(csms, "avail-f3", 0, "Inoperative"),
      ).toEqual({ status: "Accepted" });
      await drainWire(cp, csms);
      const from = callsOf(csms, "StatusNotification").length;
      const boots = callsOf(csms, "BootNotification").length;

      cp.boot();
      await csms.waitForFrame(
        (f) =>
          callOf("BootNotification")(f) &&
          callsOf(csms, "BootNotification").indexOf(f) === boots,
      );
      const boot = callsOf(csms, "BootNotification")[boots];
      csms.replyCallResult(boot[1] as string, {
        status: "Accepted",
        currentTime: "2026-09-17T00:00:00.000Z",
        interval: 300,
      });
      await until(
        () => statusesSince(csms, from).length >= 2,
        "the boot StatusNotifications",
      );

      expect(statusesSince(csms, from)).toEqual([
        "0:Unavailable",
        "1:Unavailable",
      ]);
      expect(cp.status).toBe(OCPPStatus.Unavailable);
    } finally {
      stopAnswering();
      cp.disconnect();
      await csms.stop();
    }
  });
});

describe("OCPP 1.6 charge-point-level availability across a restart (--state-db)", () => {
  /** The StatusNotification of connector 0 at the first Accepted boot. */
  async function bootedConnector0(db: BunSqliteDatabase, id: string) {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, id, "OCPP-1.6J", {
      database: db,
    });
    const first = callsOf(csms, "StatusNotification")[0];
    cp.disconnect();
    await csms.stop();
    return (first[3] as { connectorId: number; status: string }).status;
  }

  it("a persisted ChangeAvailability(0, Inoperative) comes back Unavailable", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const csms = startMockCsms();
      const cp = await bootedChargePoint(csms, "CP16-AVAIL-DB", "OCPP-1.6J", {
        database: db,
      });
      const stopAnswering = answerEverythingElse(csms, []);
      expect(
        await changeAvailability(csms, "avail-db", 0, "Inoperative"),
      ).toEqual({ status: "Accepted" });
      await drainWire(cp, csms);
      stopAnswering();
      cp.disconnect();
      await csms.stop();

      expect(await bootedConnector0(db, "CP16-AVAIL-DB")).toBe("Unavailable");
    } finally {
      db.close();
    }
  });

  it("a scheduled flip applied while offline does not persist the charge point Inoperative", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      const csms = startMockCsms();
      const cp = await bootedChargePoint(csms, "CP16-AVAIL-OFF", "OCPP-1.6J", {
        database: db,
      });
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      const stopAnswering = answerEverythingElse(csms, ["StartTransaction"]);
      void cp.startTransaction("TAG-OFF", 1);
      const start = await csms.waitForCall("StartTransaction");
      csms.replyCallResult(start.messageId, {
        transactionId: 31,
        idTagInfo: { status: "Accepted" },
      });
      await until(() => cp.getConnector(1)?.transaction?.id === 31, "id 31");
      expect(
        await changeAvailability(csms, "avail-off", 1, "Inoperative"),
      ).toEqual({ status: "Scheduled" });
      stopAnswering();
      // Offline: the status turns Unavailable, which is no availability
      // change; the stop applies the scheduled flip and persists.
      cp.disconnect();
      cp.stopTransaction(1, "Local");
      expect(cp.status).toBe(OCPPStatus.Unavailable);
      await csms.stop();

      expect(await bootedConnector0(db, "CP16-AVAIL-OFF")).toBe("Available");
    } finally {
      db.close();
    }
  });
});
