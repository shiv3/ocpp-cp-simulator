import { describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { StationRuntime } from "../../charge-point/StationRuntime";
import { BunSqliteDatabase } from "../../persistence/BunSqliteDatabase";
import { answerTo, type MockCsms, startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  callOf,
  callsOf,
  stationFor,
} from "./stationHarness";

/**
 * OCPP 1.6 §5.2 / §4.9: a ChangeAvailability(connectorId 0) that waits for a
 * transaction, together with what else can happen until it ends: a request that
 * names a connector, the opposite request, a BootNotification and a restart.
 */

const settle = () => new Promise((r) => setTimeout(r, 60));

const statuses = (csms: MockCsms, from = 0): string[] =>
  callsOf(csms, "StatusNotification")
    .slice(from)
    .map((f) => {
      const p = f[3] as { connectorId: number; status: string };
      return `${p.connectorId}:${p.status}`;
    });

let ids = 0;
async function change(
  csms: MockCsms,
  connectorId: number,
  type: "Operative" | "Inoperative",
): Promise<string> {
  const id = `ca-${++ids}`;
  csms.send([2, id, "ChangeAvailability", { connectorId, type }]);
  const answer = await csms.waitForFrame(answerTo(id));
  await settle();
  return (answer[2] as { status: string }).status;
}

interface Station {
  readonly cp: ChargePoint;
  readonly csms: MockCsms;
  readonly close: () => Promise<void>;
}

/** A booted station of two connectors, with what `database` has stored. */
async function booted(
  id: string,
  database: BunSqliteDatabase | null = null,
): Promise<Station> {
  const csms = startMockCsms();
  const cp = stationFor(csms, id, "OCPP-1.6J", { connectors: 2, database });
  new StationRuntime(cp).readBackConnectors();
  const stopAnswering = answerEverythingElse(csms, []);
  const answered = new Set<string>();
  const boots = setInterval(() => {
    for (const boot of callsOf(csms, "BootNotification")) {
      const messageId = boot[1] as string;
      if (answered.has(messageId)) continue;
      answered.add(messageId);
      csms.replyCallResult(messageId, {
        status: "Accepted",
        currentTime: "2026-09-17T00:00:00.000Z",
        interval: 300,
      });
    }
  }, 5);
  cp.connect();
  await csms.waitForFrame(callOf("StatusNotification"));
  await settle();
  return {
    cp,
    csms,
    close: async () => {
      stopAnswering();
      clearInterval(boots);
      cp.dispose();
      await csms.stop();
    },
  };
}

/** What the daemon does when a connector changes. */
function store(cp: ChargePoint, connectorId: number): void {
  cp.stationStore.changed({
    slice: "connector",
    connectorId,
    runtime: cp.getConnector(connectorId)!.snapshotRuntime(),
  });
}

/** The same, with a transaction on connector 1 and the station set Inoperative
 *  behind it. */
async function waiting(
  id: string,
  database: BunSqliteDatabase | null = null,
): Promise<Station> {
  const s = await booted(id, database);
  s.cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  await s.cp.startTransaction("TAG", 1);
  await settle();
  store(s.cp, 1);
  expect(await change(s.csms, 0, "Inoperative")).toBe("Scheduled");
  store(s.cp, 2);
  return s;
}

describe("OCPP 1.6 ChangeAvailability(0) waiting for a transaction", () => {
  it("is dropped by the opposite request, which is Accepted", async () => {
    const s = await waiting("CP16-AVC-OPP");
    try {
      const from = callsOf(s.csms, "StatusNotification").length;
      expect(await change(s.csms, 0, "Operative")).toBe("Accepted");
      expect(statuses(s.csms, from)).toEqual(["0:Available", "2:Available"]);
      s.cp.stopTransaction(1, "Local");
      await settle();
      expect(statuses(s.csms, from).slice(2)).toEqual([
        "1:Finishing",
        "1:Available",
      ]);
    } finally {
      await s.close();
    }
  });

  it("leaves a connector named Operative since in service, and only that one", async () => {
    const s = await waiting("CP16-AVC-NAMED");
    try {
      const from = callsOf(s.csms, "StatusNotification").length;
      // Connector 1 is Operative: Accepted, and nothing waits any more.
      expect(await change(s.csms, 1, "Operative")).toBe("Accepted");
      expect(statuses(s.csms, from)).toEqual(["0:Unavailable"]);
      s.cp.stopTransaction(1, "Local");
      await settle();
      expect(statuses(s.csms, from).slice(1)).toEqual([
        "1:Finishing",
        "1:Available",
      ]);
      expect(s.cp.getConnector(2)?.status).toBe(OCPPStatus.Unavailable);
    } finally {
      await s.close();
    }
  });

  it("still waits after a boot while the transaction runs", async () => {
    const s = await waiting("CP16-AVC-BOOT");
    try {
      const from = callsOf(s.csms, "StatusNotification").length;
      s.cp.boot();
      await settle();
      expect(statuses(s.csms, from)).toContain("0:Available");
      expect(statuses(s.csms, from)).toContain("2:Unavailable");
      const before = callsOf(s.csms, "StatusNotification").length;
      s.cp.stopTransaction(1, "Local");
      await settle();
      expect(statuses(s.csms, before)).toEqual([
        "1:Finishing",
        "1:Unavailable",
        "0:Unavailable",
      ]);
    } finally {
      await s.close();
    }
  });

  it("survives a restart that resumes the transaction", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    try {
      await (await waiting("CP16-AVC-RESTART", db)).close();
      const s = await booted("CP16-AVC-RESTART", db);
      try {
        expect(s.cp.getConnector(1)?.hasRunningTransaction).toBe(true);
        expect(statuses(s.csms)[0]).toBe("0:Available");
        expect(statuses(s.csms)).toContain("2:Unavailable");
        const before = callsOf(s.csms, "StatusNotification").length;
        s.cp.stopTransaction(1, "Local");
        await settle();
        expect(statuses(s.csms, before)).toEqual([
          "1:Finishing",
          "1:Unavailable",
          "0:Unavailable",
        ]);
        store(s.cp, 1);
      } finally {
        await s.close();
      }
      // The change is in force now, so the next boot reports it.
      const again = await booted("CP16-AVC-RESTART", db);
      expect(statuses(again.csms).slice(0, 3)).toEqual([
        "0:Unavailable",
        "1:Unavailable",
        "2:Unavailable",
      ]);
      expect(again.csms.received.some(callOf("StartTransaction"))).toBe(false);
      await again.close();
    } finally {
      db.close();
    }
  });
});
