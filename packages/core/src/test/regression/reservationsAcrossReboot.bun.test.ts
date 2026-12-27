import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";

/**
 * OCPP 2.x: Reserved is persistent across reboots (B01.FR.13, B11.FR.05), so
 * a Reset keeps the reservations, with their expiry running through the
 * restart. `reservations.lostOn: ["boot"]` is the station that forgets them;
 * OCPP 1.6 has no such rule and drops them as before.
 */

let runs: BehaviorRun[] = [];
afterEach(async () => {
  for (const r of runs) await r.dispose();
  runs = [];
});

async function station(
  version: "1.6" | "2.0.1" | "2.1",
  responders: Parameters<typeof runBehavior>[0]["responders"] = {},
): Promise<BehaviorRun> {
  const run = await runBehavior({ version, responders });
  runs.push(run);
  return run;
}

async function reserve(run: BehaviorRun, expiresInMs: number): Promise<void> {
  const expiry = new Date(run.clock.now() + expiresInMs).toISOString();
  const { payload } =
    run.version === "1.6"
      ? await run.call("ReserveNow", {
          connectorId: 1,
          expiryDate: expiry,
          idTag: "TAG",
          reservationId: 7,
        })
      : await run.call("ReserveNow", {
          id: 7,
          expiryDateTime: expiry,
          idToken: { idToken: "TAG", type: "ISO14443" },
          evseId: 1,
        });
  expect((payload as { status: string }).status).toBe("Accepted");
  await run.settle();
}

/** The CSMS asks for a reset: on 2.x the station reboots in place. */
async function reset(run: BehaviorRun): Promise<void> {
  await run.call("Reset", {
    type: run.version === "1.6" ? "Hard" : "Immediate",
  });
}

/** A power loss: the station reconnects and boots. */
async function powerCycle(run: BehaviorRun, lossMs = 5_000): Promise<void> {
  run.cp.powerLoss({ restoreAfterMs: lossMs });
  for (let i = 0; i < 100 && !(run.cp.isOnline() && run.cp.bootAccepted); i++) {
    await run.advance(2_000);
  }
  await run.advance(2_000);
}

const held = (run: BehaviorRun) =>
  run.cp.reservationManager.getAllReservations().map((r) => r.reservationId);
const status = (run: BehaviorRun): string => run.cp.getConnector(1)!.status;
const reported = (run: BehaviorRun): string[] =>
  run
    .callsOf("StatusNotification")
    .map((f) => (f.payload as { connectorStatus?: string }).connectorStatus!)
    .filter(Boolean);

describe("reservations across a Reset", () => {
  for (const version of ["2.0.1", "2.1"] as const) {
    test(`${version}: kept, Reserved is reported again, and the expiry runs through the restart`, async () => {
      const run = await station(version);
      await reserve(run, 10 * 60_000);
      expect(status(run)).toBe("Reserved");
      await reset(run);
      await run.advanceInSteps(30_000, 2_000);
      expect(run.callsOf("BootNotification").length).toBeGreaterThan(0);
      expect(held(run)).toEqual([7]);
      expect(status(run)).toBe("Reserved");
      expect(reported(run).at(-1)).toBe("Reserved");
      // The expiry still ends it, through the existing path.
      await run.advanceInSteps(11 * 60_000, 30_000);
      expect(held(run)).toEqual([]);
      expect(status(run)).toBe("Available");
      expect(run.callsOf("ReservationStatusUpdate")).toHaveLength(1);
    });
  }

  test("2.0.1: one that expired while the station was down ends after the status reports", async () => {
    const run = await station("2.0.1");
    await reserve(run, 30_000);
    await powerCycle(run, 60_000);
    expect(held(run)).toEqual([]);
    expect(status(run)).toBe("Available");
    const updates = run.callsOf("ReservationStatusUpdate");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.payload).toMatchObject({
      reservationId: 7,
      reservationUpdateStatus: "Expired",
    });
  });

  test("2.0.1: a hard restart (power loss) keeps one that is still valid", async () => {
    const run = await station("2.0.1");
    await reserve(run, 10 * 60_000);
    await powerCycle(run, 20_000);
    expect(held(run)).toEqual([7]);
    expect(status(run)).toBe("Reserved");
  });

  test("2.0.1: reservations.lostOn boot drops them, as the station always did", async () => {
    const run = await station("2.0.1");
    run.cp.stationOptions.set("runtime", {
      reservations: { lostOn: ["boot"] },
    });
    await reserve(run, 10 * 60_000);
    await reset(run);
    await run.advanceInSteps(30_000, 2_000);
    expect(held(run)).toEqual([]);
    expect(status(run)).toBe("Available");
  });

  test("1.6: unchanged, a Reset drops them", async () => {
    const run = await station("1.6");
    await reserve(run, 10 * 60_000);
    await reset(run);
    await run.advanceInSteps(120_000, 5_000);
    expect(held(run)).toEqual([]);
    expect(status(run)).not.toBe("Reserved");
  });
});
