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

/**
 * The paths a reboot adds: the boot is not Accepted at once, the power fails
 * again before it is, a connector is not operative, an EVSE holds two
 * connectors, and the expiry falls inside the gate (B01.FR.08).
 */
describe("reservations across a reboot that is not Accepted at once", () => {
  type BootAnswer = "Accepted" | "Pending" | "Rejected";
  let answer: BootAnswer = "Accepted";
  const boots = (): Record<string, unknown> => ({
    BootNotification: () => ({
      currentTime: "2030-01-01T00:00:00.000Z",
      interval: 5,
      status: answer,
    }),
  });
  const reservedReports = (run: BehaviorRun): number =>
    reported(run).filter((s) => s === "Reserved").length;

  for (const first of ["Pending", "Rejected"] as const) {
    test(`2.0.1: a ${first} boot holds the reservation back; it returns once, after the acceptance`, async () => {
      answer = "Accepted";
      const run = await station(
        "2.0.1",
        boots() as Parameters<typeof station>[1],
      );
      await reserve(run, 10 * 60_000);
      const before = reservedReports(run);
      answer = first;
      run.cp.powerLoss({ restoreAfterMs: 5_000 });
      await run.advanceInSteps(40_000, 2_000);
      expect(run.callsOf("BootNotification").length).toBeGreaterThan(1);
      expect(run.cp.bootAccepted).toBe(false);
      // Nothing is reported as Reserved before the boot is Accepted.
      expect(reservedReports(run)).toBe(before);
      answer = "Accepted";
      await run.advanceInSteps(60_000, 2_000);
      expect(run.cp.bootAccepted).toBe(true);
      expect(held(run)).toEqual([7]);
      expect(status(run)).toBe("Reserved");
      expect(reservedReports(run)).toBe(before + 1);
    });
  }

  test("2.0.1: a second power loss before the first boot was Accepted leaves one reservation", async () => {
    answer = "Accepted";
    const run = await station(
      "2.0.1",
      boots() as Parameters<typeof station>[1],
    );
    await reserve(run, 10 * 60_000);
    answer = "Pending";
    run.cp.powerLoss({ restoreAfterMs: 5_000 });
    await run.advanceInSteps(20_000, 2_000);
    expect(run.cp.bootAccepted).toBe(false);
    run.cp.powerLoss({ restoreAfterMs: 5_000 });
    await run.advanceInSteps(20_000, 2_000);
    expect(run.cp.bootAccepted).toBe(false);
    answer = "Accepted";
    await run.advanceInSteps(60_000, 2_000);
    expect(run.cp.bootAccepted).toBe(true);
    expect(held(run)).toEqual([7]);
    expect(status(run)).toBe("Reserved");
  });

  // H01.FR.16/17 (2.0.1 and 2.1): a reservation ends when its EVSE becomes
  // Faulted or Unavailable, with ReservationStatusUpdate Removed.
  const removals = (run: BehaviorRun) =>
    run
      .callsOf("ReservationStatusUpdate")
      .map(
        (f) =>
          (f.payload as { reservationUpdateStatus: string })
            .reservationUpdateStatus,
      );

  test("2.0.1: Inoperative ends the reservation; a boot brings nothing back (H01.FR.17)", async () => {
    answer = "Accepted";
    const run = await station(
      "2.0.1",
      boots() as Parameters<typeof station>[1],
    );
    await reserve(run, 10 * 60_000);
    await run.call("ChangeAvailability", { operationalStatus: "Inoperative" });
    await run.advanceInSteps(10_000, 2_000);
    expect(removals(run)).toEqual(["Removed"]);
    await powerCycle(run, 5_000);
    expect(status(run)).toBe("Unavailable");
    expect(held(run)).toEqual([]);
    expect(removals(run)).toEqual(["Removed"]);
    await run.call("ChangeAvailability", { operationalStatus: "Operative" });
    await run.advanceInSteps(10_000, 2_000);
    expect(status(run)).toBe("Available");
    expect(removals(run)).toEqual(["Removed"]);
  });

  test("2.0.1: Inoperative set while the station is down: the carried reservation ends once after the boot (H01.FR.17)", async () => {
    answer = "Accepted";
    const run = await station(
      "2.0.1",
      boots() as Parameters<typeof station>[1],
    );
    await reserve(run, 10 * 60_000);
    run.cp.powerLoss({ restoreAfterMs: 10_000 });
    await run.advance(2_000);
    run.cp.getConnector(1)!.availability = "Inoperative";
    await run.advanceInSteps(40_000, 2_000);
    expect(run.cp.bootAccepted).toBe(true);
    expect(held(run)).toEqual([]);
    expect(status(run)).toBe("Unavailable");
    expect(reported(run).at(-1)).toBe("Unavailable");
    expect(removals(run)).toEqual(["Removed"]);
  });

  test("2.0.1: a fault raised before the carried reservation is back: the carried reservation ends once after the boot, the connector stays Faulted (H01.FR.16)", async () => {
    answer = "Accepted";
    const run = await station(
      "2.0.1",
      boots() as Parameters<typeof station>[1],
    );
    await reserve(run, 10 * 60_000);
    // The boot after the power loss is Pending: the reservation is carried,
    // not yet back, when the fault arrives.
    answer = "Pending";
    run.cp.powerLoss({ restoreAfterMs: 5_000 });
    await run.advanceInSteps(20_000, 2_000);
    expect(run.cp.bootAccepted).toBe(false);
    run.cp.faults.raise({ connectorId: 1, errorCode: "GroundFailure" });
    answer = "Accepted";
    await run.advanceInSteps(40_000, 2_000);
    expect(run.cp.bootAccepted).toBe(true);
    expect(held(run)).toEqual([]);
    expect(status(run)).toBe("Faulted");
    expect(reported(run).at(-1)).toBe("Faulted");
    expect(removals(run)).toEqual(["Removed"]);
  });

  test("2.0.1: an EVSE of two connectors with one Inoperative keeps its reservation across a reboot (H01.FR.17 speaks of the EVSE)", async () => {
    answer = "Accepted";
    const run = await runBehavior({
      version: "2.0.1",
      connectors: 2,
      transportOptions: { topology: { evses: [{ connectors: [{}, {}] }] } },
    });
    runs.push(run);
    await reserve(run, 10 * 60_000);
    await run.call("ChangeAvailability", {
      operationalStatus: "Inoperative",
      evse: { id: 1, connectorId: 1 },
    });
    await run.advanceInSteps(10_000, 2_000);
    const both = (): string[] =>
      [1, 2].map((i) => run.cp.getConnector(i)!.status);
    expect(both()).toEqual(["Unavailable", "Reserved"]);
    await powerCycle(run, 5_000);
    expect(held(run)).toEqual([7]);
    expect(both()).toEqual(["Unavailable", "Reserved"]);
    expect(removals(run)).toEqual([]);
  });

  test("2.0.1: an EVSE with two connectors reserved as a whole comes back Reserved on both, once", async () => {
    answer = "Accepted";
    const run = await runBehavior({
      version: "2.0.1",
      connectors: 2,
      transportOptions: { topology: { evses: [{ connectors: [{}, {}] }] } },
    });
    runs.push(run);
    await reserve(run, 10 * 60_000);
    const both = (): string[] =>
      [1, 2].map((i) => run.cp.getConnector(i)!.status);
    expect(both()).toEqual(["Reserved", "Reserved"]);
    await powerCycle(run, 5_000);
    expect(held(run)).toEqual([7]);
    expect(both()).toEqual(["Reserved", "Reserved"]);
    expect(run.callsOf("ReservationStatusUpdate")).toHaveLength(0);
  });

  test("2.0.1: an expiry inside the gate is reported once, after the boot is Accepted (B01.FR.08)", async () => {
    answer = "Accepted";
    const run = await station(
      "2.0.1",
      boots() as Parameters<typeof station>[1],
    );
    await reserve(run, 30_000);
    answer = "Pending";
    await reset(run);
    await run.advanceInSteps(60_000, 2_000);
    expect(run.cp.bootAccepted).toBe(false);
    expect(run.callsOf("ReservationStatusUpdate")).toHaveLength(0);
    answer = "Accepted";
    await run.advanceInSteps(60_000, 2_000);
    expect(run.cp.bootAccepted).toBe(true);
    const updates = run.callsOf("ReservationStatusUpdate");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.payload).toMatchObject({
      reservationId: 7,
      reservationUpdateStatus: "Expired",
    });
    expect(held(run)).toEqual([]);
    expect(status(run)).toBe("Available");
  });
});
