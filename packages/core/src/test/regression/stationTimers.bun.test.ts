import { describe, expect, it } from "bun:test";
import { VirtualClock } from "../../cp/shared/clock";
import { Rig } from "../goldenWire/rig";

// docs/analyses/station-core.md, slice `timers`: a station's timers are state,
// held in one place and armed on its own clock, and disposing the station
// drops them all.
async function stationOnVirtualClock(version: "1.6" | "2.0.1") {
  const clock = new VirtualClock();
  const rig = await Rig.create({
    version,
    memory: true,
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
});
