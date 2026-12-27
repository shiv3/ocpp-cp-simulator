import { afterEach, describe, expect, it } from "bun:test";

import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import { answerEverythingElse, callsOf, stationFor } from "./stationHarness";

/**
 * After an accepted boot, and when a link comes back, the station reports the
 * state it has now (1.6 §4.9; 2.0.1 / 2.1 B01.FR.05, B04.FR.01/02). An active
 * hardware fault is part of it: neither a boot nor a reset repairs anything.
 * On 2.x a station fault (connector 0) has no StatusNotification.
 */
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, done: () => boolean): Promise<void> {
  const end = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(10);
  }
}

function acceptBoots(csms: MockCsms): () => void {
  const seen = new Set<string>();
  const timer = setInterval(() => {
    for (const [, id] of callsOf(csms, "BootNotification") as string[][]) {
      if (seen.has(id)) continue;
      seen.add(id);
      csms.replyCallResult(id, {
        status: "Accepted",
        currentTime: new Date().toISOString(),
        interval: 300,
      });
    }
  }, 5);
  return () => clearInterval(timer);
}

const VERSIONS = ["OCPP-1.6J", "OCPP-2.0.1", "OCPP-2.1"] as const;
type Version = (typeof VERSIONS)[number];

interface Reported {
  readonly connector: number;
  readonly status: string;
  readonly errorCode?: string;
}

/** The StatusNotifications of `frames`, by the simulator's connector number. */
function reports(frames: OcppFrame[]): Reported[] {
  return frames
    .filter((f) => f[0] === 2 && f[2] === "StatusNotification")
    .map((f) => {
      const p = f[3] as Record<string, string & number>;
      return {
        connector: p["evseId"] ?? p["connectorId"],
        status: p["connectorStatus"] ?? p["status"],
        ...(p["errorCode"] ? { errorCode: p["errorCode"] } : {}),
      };
    });
}

async function started(
  version: Version,
  bootOnReconnect: "spec" | "always" = "spec",
): Promise<{ csms: MockCsms; cp: ChargePoint }> {
  const csms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = stationFor(csms, "CP-FAULT", version, {
    connectors: 2,
    bootOnReconnect,
  });
  cleanups.push(() => cp.disconnect());
  cleanups.push(answerEverythingElse(csms, ["BootNotification"]));
  cleanups.push(acceptBoots(csms));
  cp.connect();
  await until("the first statuses", () => reports(csms.received).length >= 2);
  await sleep(100);
  return { csms, cp };
}

const breakIt = (cp: ChargePoint) => {
  cp.faults.raise({ connectorId: 0, errorCode: "InternalError", info: "main" });
  cp.faults.raise({ connectorId: 1, errorCode: "GroundFailure" });
};

const boots = (csms: MockCsms) => callsOf(csms, "BootNotification").length;

async function outage(
  { csms, cp }: { csms: MockCsms; cp: ChargePoint },
  meanwhile: () => void = () => undefined,
): Promise<Reported[]> {
  const opened = csms.openCount();
  const before = csms.received.length;
  csms.closeCurrentConnection(1006);
  await until("the drop", () => !cp.isOnline());
  meanwhile();
  await until("the reconnect", () => csms.openCount() > opened);
  await sleep(400);
  return reports(csms.received.slice(before));
}

/** What `seen` leaves the CSMS with, for the station and both connectors. */
function lastOf(seen: Reported[]): Record<number, Reported> {
  return Object.fromEntries(seen.map((r) => [r.connector, r]));
}

for (const version of VERSIONS) {
  const v16 = version === "OCPP-1.6J";
  const at = (connector: number, status: string, errorCode: string) => ({
    connector,
    status,
    ...(v16 ? { errorCode } : {}),
  });
  const broken = lastOf([
    ...(v16 ? [at(0, "Faulted", "InternalError")] : []),
    at(1, "Faulted", "GroundFailure"),
  ]);
  const well = lastOf([
    ...(v16 ? [at(0, "Available", "NoError")] : []),
    at(1, "Available", "NoError"),
  ]);
  const good = at(2, "Available", "NoError");
  const notWell = (seen: Reported[]) =>
    seen.filter((r) => r.connector < 2 && r.status !== "Faulted");

  describe(`${version}: an active fault across a boot and an outage`, () => {
    for (const type of v16 ? ["Soft", "Hard"] : ["OnIdle", "Immediate"]) {
      it(`a ${type} reset`, async () => {
        const { csms, cp } = await started(version);
        breakIt(cp);
        await sleep(100);
        const before = csms.received.length;
        csms.sendText(JSON.stringify([2, `reset-${type}`, "Reset", { type }]));
        await until("the reboot", () => boots(csms) === 2);
        await sleep(400);
        const seen = reports(csms.received.slice(before));
        expect(notWell(seen)).toEqual([]);
        expect(lastOf(seen)).toEqual({ ...broken, 2: good });
      }, 30_000);
    }

    if (v16) {
      it("a reconnect with a boot", async () => {
        const s = await started(version, "always");
        breakIt(s.cp);
        await sleep(100);
        const seen = await outage(s);
        expect(boots(s.csms)).toBe(2);
        expect(notWell(seen)).toEqual([]);
        expect(lastOf(seen)).toEqual({ ...broken, 2: good });
      }, 30_000);
    }

    it("a reconnect without a boot has nothing new to say", async () => {
      const s = await started(version);
      breakIt(s.cp);
      await sleep(100);
      const seen = await outage(s);
      expect(boots(s.csms)).toBe(1);
      expect(seen).toEqual([]);
      expect(s.cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);
    }, 30_000);

    for (const mode of v16
      ? (["spec", "always"] as const)
      : ["spec" as const]) {
      it(`raised while offline, bootOnReconnect ${mode}`, async () => {
        const s = await started(version, mode);
        const seen = await outage(s, () => breakIt(s.cp));
        expect(notWell(seen)).toEqual([]);
        expect(lastOf(seen)).toMatchObject(broken);
      }, 30_000);

      it(`cleared while offline, bootOnReconnect ${mode}`, async () => {
        const s = await started(version, mode);
        breakIt(s.cp);
        await sleep(100);
        const seen = await outage(s, () => s.cp.faults.clear({ all: true }));
        expect(lastOf(seen)).toMatchObject(well);
      }, 30_000);
    }

    // A fault cancels the reservation of its connector (1.6 §5.13; 2.x
    // H01.FR.16, which reports it), so neither a boot nor the repair brings it
    // back.
    for (const offline of [false, true]) {
      it(`a reserved connector ${offline ? "that breaks while offline" : "that is broken when it reboots"}`, async () => {
        const s = await started(version);
        const { csms, cp } = s;
        const expiry = new Date(Date.now() + 3_600_000).toISOString();
        csms.sendText(
          JSON.stringify([
            2,
            "reserve",
            "ReserveNow",
            v16
              ? {
                  connectorId: 1,
                  expiryDate: expiry,
                  idTag: "TAG",
                  reservationId: 7,
                }
              : {
                  id: 7,
                  evseId: 1,
                  expiryDateTime: expiry,
                  idToken: { idToken: "TAG", type: "Central" },
                },
          ]),
        );
        await until("the reservation", () =>
          reports(csms.received).some((r) => r.status === "Reserved"),
        );
        const before = csms.received.length;
        if (offline) {
          await outage(s, () => breakIt(cp));
        } else {
          breakIt(cp);
          await sleep(100);
          csms.sendText(
            JSON.stringify([
              2,
              "reset",
              "Reset",
              { type: v16 ? "Hard" : "Immediate" },
            ]),
          );
          await until("the reboot", () => boots(csms) === 2);
          await sleep(400);
        }
        const seen = reports(csms.received.slice(before));
        expect(notWell(seen)).toEqual([]);
        expect(lastOf(seen)).toMatchObject(broken);
        const cleared = csms.received.length;
        cp.faults.clear({ all: true });
        await sleep(200);
        expect(lastOf(reports(csms.received.slice(cleared)))).toEqual(well);
        expect(
          callsOf(csms, "ReservationStatusUpdate").map((f) => f[3]),
        ).toEqual(
          v16 ? [] : [{ reservationId: 7, reservationUpdateStatus: "Removed" }],
        );
      }, 30_000);
    }

    it("cleared after the boot: available again", async () => {
      const { csms, cp } = await started(version, "always");
      breakIt(cp);
      csms.sendText(
        JSON.stringify([
          2,
          "reset",
          "Reset",
          { type: v16 ? "Hard" : "Immediate" },
        ]),
      );
      await until("the reboot", () => boots(csms) === 2);
      await sleep(400);
      const before = csms.received.length;
      cp.faults.clear({ all: true });
      await sleep(200);
      expect(lastOf(reports(csms.received.slice(before)))).toEqual(well);
    }, 30_000);
  });
}

describe("OCPP-1.6J: the status of a broken station", () => {
  it("TriggerMessage asks for the current one (§5.17)", async () => {
    const { csms, cp } = await started("OCPP-1.6J");
    breakIt(cp);
    await sleep(100);
    const before = csms.received.length;
    csms.sendText(
      JSON.stringify([
        2,
        "trigger",
        "TriggerMessage",
        { requestedMessage: "StatusNotification" },
      ]),
    );
    await sleep(300);
    expect(reports(csms.received.slice(before))).toEqual([
      { connector: 0, status: "Faulted", errorCode: "InternalError" },
      { connector: 1, status: "Faulted", errorCode: "GroundFailure" },
      { connector: 2, status: "Available", errorCode: "NoError" },
    ]);
  }, 30_000);
});
