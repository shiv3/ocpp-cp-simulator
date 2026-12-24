import { describe, expect, it } from "bun:test";
import { OCPPStatus, ReservationStatus } from "../../cp/domain/types/OcppTypes";
import { VirtualClock } from "../../cp/shared/clock";
import { Rig } from "../goldenWire/rig";

// docs/analyses/station-core.md, slice `timers`: a station's timers are state,
// held in one place and armed on its own clock, and disposing the station
// drops them all.
async function stationOnVirtualClock(version: "1.6" | "2.0.1", connectors = 1) {
  const clock = new VirtualClock();
  const rig = await Rig.create({
    version,
    memory: true,
    connectors,
    simulation: { clock, seed: "timers" },
  });
  await clock.advanceBy(1);
  await rig.csms.settle();
  return { clock, rig };
}

describe("station timers", () => {
  for (const version of ["1.6", "2.0.1"] as const) {
    it(`${version}: the heartbeat is a named deadline, and disposing the station leaves no timer armed`, async () => {
      const { clock, rig } = await stationOnVirtualClock(version);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the owner is private; the test reads its state
      const timers = (rig.cp as any)._timers;
      expect(rig.cp.heartbeat.intervalSeconds).toBeGreaterThan(0);
      expect(timers.armed()).toContain("heartbeat");
      expect(JSON.parse(JSON.stringify(timers.snapshot()))).toEqual(
        timers.snapshot(),
      );
      expect(clock.pending).toBeGreaterThan(0);

      rig.cp.dispose();

      expect(timers.armed()).toEqual([]);
      expect(clock.pending).toBe(0);
    });
  }

  it("connection timeouts of two connectors on one instant fire in the order they were armed", async () => {
    const { clock, rig } = await stationOnVirtualClock("1.6", 2);
    rig.cp.configuration.applyChange("ConnectionTimeOut", "5");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const timers = (rig.cp as any)._timers;
    const mark = rig.csms.mark();
    rig.cp.updateConnectorStatus(2, OCPPStatus.Preparing);
    rig.cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    expect(
      timers.armed().filter((n: string) => n.startsWith("connectionTimeout")),
    ).toEqual(["connectionTimeout:2", "connectionTimeout:1"]);
    await clock.advanceBy(5_000);
    await rig.csms.settle();
    const finishing = rig.frames
      .slice(mark)
      .filter(
        (f) =>
          f.dir === "CP>" &&
          f.action === "StatusNotification" &&
          (f.payload as { status?: string }).status === "Finishing",
      )
      .map((f) => (f.payload as { connectorId: number }).connectorId);
    expect(finishing).toEqual([2, 1]);
    expect(timers.armed()).not.toContain("connectionTimeout:1");
  });

  it("reservations expire as named deadlines, in the order they were made on one instant, and dispose drops them", async () => {
    const { clock, rig } = await stationOnVirtualClock("1.6", 2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const timers = (rig.cp as any)._timers;
    const manager = rig.cp.reservationManager;
    const expiry = new Date(clock.now() + 30_000);
    expect(manager.createReservation(2, expiry, "TAG-B", undefined, 7)).toBe(
      ReservationStatus.Accepted,
    );
    expect(manager.createReservation(1, expiry, "TAG-A", undefined, 3)).toBe(
      ReservationStatus.Accepted,
    );
    expect(timers.armed()).toEqual(
      expect.arrayContaining([
        "reservationExpiry:7",
        "reservationExpiry:3",
        "reservationSweep",
      ]),
    );
    const lapsed: number[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const control = (rig.cp as any)._parts.statusControl;
    const original = control.onReservationExpired.bind(control);
    control.onReservationExpired = (connectorId: number, r: unknown) => {
      lapsed.push(connectorId);
      original(connectorId, r);
    };
    await clock.advanceBy(30_000);
    await rig.csms.settle();
    expect(
      timers.armed().some((n: string) => n.startsWith("reservationExpiry")),
    ).toBe(false);
    expect(lapsed).toEqual([2, 1]);
    expect(manager.getAllReservations()).toEqual([]);

    manager.createReservation(
      1,
      new Date(clock.now() + 60_000),
      "T",
      undefined,
      9,
    );
    rig.cp.dispose();
    expect(timers.armed()).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  it("sampling timers of a running transaction are named deadlines, send MeterValues on the wire, and go with the station", async () => {
    const { clock, rig } = await stationOnVirtualClock("1.6");
    const { configuration } = rig.cp;
    configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    configuration.applyChange("MeterValueSampleInterval", "10");
    configuration.applyChange("ClockAlignedDataInterval", "60");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const timers = (rig.cp as any)._timers;
    const mark = rig.csms.mark();
    await rig.cp.startTransaction("TAG-S", 1);
    await rig.csms.settle();
    const armed: string[] = timers.armed();
    expect(armed).toEqual(
      expect.arrayContaining(["meterSampling:1", "meterAligned"]),
    );
    await clock.advanceBy(35_000);
    await rig.csms.settle();
    const meterValues = rig.frames
      .slice(mark)
      .filter((f) => f.dir === "CP>" && f.action === "MeterValues");
    expect(meterValues.length).toBeGreaterThanOrEqual(3);

    rig.cp.dispose();
    expect(timers.armed()).toEqual([]);
    expect(clock.pending).toBe(0);
    const after = rig.frames.length;
    await clock.advanceBy(120_000);
    expect(rig.frames.length).toBe(after);
  });

  it("a rejected boot is retried by a named deadline, and a disposed station does not retry", async () => {
    const boot = (nth: number) => ({
      result: {
        status: nth === 1 ? "Rejected" : "Accepted",
        currentTime: "2030-01-01T00:00:00.000Z",
        interval: 30,
      },
    });
    const start = async () => {
      const clock = new VirtualClock();
      const rig = await Rig.create({
        version: "1.6",
        memory: true,
        simulation: { clock, seed: "timers" },
        responders: { BootNotification: (_p, { nth }) => boot(nth) },
      });
      await clock.advanceBy(1);
      await rig.csms.settle();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
      return { clock, rig, timers: (rig.cp as any)._timers };
    };
    const boots = (rig: Rig) =>
      rig.frames.filter(
        (f) => f.dir === "CP>" && f.action === "BootNotification",
      ).length;

    const a = await start();
    expect(a.timers.armed()).toContain("bootRetry:0");
    await a.clock.advanceBy(30_000);
    await a.rig.csms.settle();
    expect(boots(a.rig)).toBe(2);
    expect(a.timers.armed()).not.toContain("bootRetry:0");

    const b = await start();
    expect(b.timers.armed()).toContain("bootRetry:0");
    b.rig.cp.dispose();
    expect(b.timers.armed()).toEqual([]);
    expect(b.clock.pending).toBe(0);
    await b.clock.advanceBy(60_000);
    expect(boots(b.rig)).toBe(1);
  });

  it("a held status, an Authorize wait and a timed power restore are named deadlines, and go with the station", async () => {
    const { clock, rig } = await stationOnVirtualClock("1.6");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const timers = (rig.cp as any)._timers;
    rig.cp.configuration.applyChange("MinimumStatusDuration", "5");
    const mark = rig.csms.mark();
    rig.cp.updateConnectorStatus(1, OCPPStatus.Preparing);
    expect(timers.armed()).toContain("heldStatus:1");
    const statuses = () =>
      rig.frames
        .slice(mark)
        .filter((f) => f.dir === "CP>" && f.action === "StatusNotification")
        .map((f) => (f.payload as { status: string }).status);
    await clock.advanceBy(4_999);
    expect(statuses()).toEqual([]);
    await clock.advanceBy(1);
    await rig.csms.settle();
    expect(statuses()).toEqual(["Preparing"]);
    expect(timers.armed()).not.toContain("heldStatus:1");

    rig.cp.updateConnectorStatus(1, OCPPStatus.Available);
    expect(timers.armed()).toContain("heldStatus:1");
    rig.cp.powerLoss({ restoreAfterMs: 20_000 });
    expect(timers.armed()).toContain("powerRestore");
    expect(timers.armed()).not.toContain("heldStatus:1");
    await clock.advanceBy(20_000);
    expect(rig.cp.poweredOff).toBe(false);
    expect(timers.armed()).not.toContain("powerRestore");

    rig.cp.powerLoss({ restoreAfterMs: 20_000 });
    rig.cp.dispose();
    expect(timers.armed()).toEqual([]);
    expect(clock.pending).toBe(0);
  });
});
