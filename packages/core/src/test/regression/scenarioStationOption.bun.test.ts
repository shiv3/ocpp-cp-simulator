import { afterEach, describe, expect, test } from "bun:test";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";
import {
  definition,
  startScenario,
  type ScenarioRun,
  type Step,
} from "../behavior/runScenario";

/**
 * The `stationOption` node: the scenario layer of the station options. It is
 * in force while the run goes, and gone when the run ends, is stopped or
 * fails, and when the station is reset; two runs on one station: the later
 * write wins and the older value shows again when the later run ends.
 */

let runs: BehaviorRun[] = [];
afterEach(async () => {
  for (const r of runs) await r.dispose();
  runs = [];
});

async function station(version: "1.6" | "2.0.1"): Promise<BehaviorRun> {
  const run = await runBehavior({ version });
  runs.push(run);
  return run;
}

const setOption = (id: string, option: string, value: string): Step => ({
  id,
  type: "stationOption",
  data: { option, value },
});
const wait = (id: string, delaySeconds: number): Step => ({
  id,
  type: "delay",
  data: { delaySeconds },
});

const mode = (run: BehaviorRun) =>
  run.cp.stationOptions.view().options.boot.onReconnect;
const source = (run: BehaviorRun) =>
  run.cp.stationOptions.view().sources["boot.onReconnect"];

async function launch(
  run: BehaviorRun,
  steps: Step[],
  id: string,
): Promise<ScenarioRun> {
  const sc = startScenario(run, definition(steps, id));
  await run.settle();
  return sc;
}

describe("stationOption node", () => {
  test("in force while the run goes, gone when it completes", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [setOption("o", "boot.onReconnect", "always"), wait("w", 30)],
      "a",
    );
    expect(mode(run)).toBe("always");
    expect(source(run)).toBe("scenario");
    await run.advanceInSteps(40_000, 5_000);
    await sc.finished;
    expect(sc.state()).toBe("completed");
    expect(mode(run)).toBe("spec");
    expect(source(run)).toBe("default");
  });

  test("gone when the run is stopped", async () => {
    const run = await station("1.6");
    const sc = await launch(
      run,
      [setOption("o", "meter.decimalSeparator", ","), wait("w", 300)],
      "a",
    );
    expect(run.cp.meterQuirks.decimalSeparator).toBe(",");
    await sc.stop();
    expect(run.cp.meterQuirks.decimalSeparator).toBe(".");
  });

  test("gone when the run fails, and a refused value fails the run", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [
        setOption("o", "boot.onReconnect", "never"),
        setOption("bad", "meter.decimalSeparator", ","),
      ],
      "a",
    );
    await run.advanceInSteps(1_000, 500);
    await sc.finished;
    expect(sc.state()).toBe("error");
    expect(sc.error()).toContain("stationOption");
    expect(mode(run)).toBe("spec");
  });

  test("a reboot the run causes keeps what it set; removing the station drops it", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [setOption("o", "boot.onReconnect", "never"), wait("w", 300)],
      "a",
    );
    expect(mode(run)).toBe("never");
    run.cp.reset("LocalReset");
    expect(mode(run)).toBe("never");
    expect(sc.state()).toBe("running");
    run.cp.dispose();
    expect(mode(run)).toBe("spec");
    await sc.stop();
  });

  test("as long as the run lasts: a reset or a power loss does not end the layer, the end of the run does", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [setOption("o", "boot.onReconnect", "never"), wait("w", 3000)],
      "a",
    );
    await run.call("Reset", { type: "Immediate" });
    await run.advanceInSteps(10_000, 2_000);
    expect(mode(run)).toBe("never");
    run.cp.powerLoss({ restoreAfterMs: 5_000 });
    await run.advanceInSteps(30_000, 2_000);
    expect(mode(run)).toBe("never");
    // The reboots did not end the run; stopping it does.
    expect(sc.state()).toBe("running");
    await sc.stop();
    expect(mode(run)).toBe("spec");
  });

  test("a run that ends after its station was taken down touches no other station", async () => {
    const old = await station("2.0.1");
    const successor = await station("2.0.1");
    successor.cp.stationOptions.set("runtime", {
      boot: { onReconnect: "always" },
    });
    const sc = await launch(
      old,
      [setOption("o", "boot.onReconnect", "never"), wait("w", 3000)],
      "late",
    );
    old.cp.dispose();
    // The late end of the run releases on its own station only.
    await sc.stop();
    expect(mode(old)).toBe("spec");
    expect(mode(successor)).toBe("always");
    expect(source(successor)).toBe("runtime");
  });

  test("two runs: the later write wins, the older shows again when it ends", async () => {
    const run = await station("2.0.1");
    const a = await launch(
      run,
      [setOption("o", "boot.onReconnect", "always"), wait("w", 100)],
      "a",
    );
    const b = await launch(
      run,
      [setOption("o", "boot.onReconnect", "never"), wait("w", 50)],
      "b",
    );
    expect(mode(run)).toBe("never");
    await run.advanceInSteps(60_000, 5_000);
    await b.finished;
    expect(mode(run)).toBe("always");
    await run.advanceInSteps(60_000, 5_000);
    await a.finished;
    expect(mode(run)).toBe("spec");
  });

  test("two runs: the older one ending first leaves the later value", async () => {
    const run = await station("2.0.1");
    const a = await launch(
      run,
      [setOption("o", "boot.onReconnect", "always"), wait("w", 20)],
      "a",
    );
    const b = await launch(
      run,
      [setOption("o", "boot.onReconnect", "never"), wait("w", 100)],
      "b",
    );
    await run.advanceInSteps(30_000, 5_000);
    await a.finished;
    expect(mode(run)).toBe("never");
    await b.stop();
    expect(mode(run)).toBe("spec");
  });

  test("a runtime write below the scenario layer shows when the run ends", async () => {
    const run = await station("2.0.1");
    run.cp.stationOptions.set("runtime", { boot: { onReconnect: "always" } });
    const sc = await launch(
      run,
      [setOption("o", "boot.onReconnect", "never"), wait("w", 10)],
      "a",
    );
    expect(mode(run)).toBe("never");
    await run.advanceInSteps(20_000, 5_000);
    await sc.finished;
    expect(mode(run)).toBe("always");
    expect(source(run)).toBe("runtime");
  });

  test("unset takes back what the run set, before the run ends", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [
        setOption("o", "boot.onReconnect", "always"),
        wait("w1", 10),
        {
          id: "u",
          type: "stationOption",
          data: { action: "unset", option: "boot.onReconnect" },
        },
        wait("w2", 100),
      ],
      "a",
    );
    expect(mode(run)).toBe("always");
    await run.advanceInSteps(15_000, 5_000);
    expect(mode(run)).toBe("spec");
    await sc.stop();
  });

  test("a list option and a flag are read from text", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [
        setOption("o1", "smartCharging.profilesLostOn", "boot, connectionLoss"),
        setOption("o2", "meter.emptyMeterValues", "true"),
        wait("w", 100),
      ],
      "a",
    );
    const options = run.cp.stationOptions.view().options;
    expect(options.smartCharging.profilesLostOn).toEqual([
      "boot",
      "connectionLoss",
    ]);
    expect(options.meter.emptyMeterValues).toBe(true);
    await sc.stop();
    expect(
      run.cp.stationOptions.view().options.smartCharging.profilesLostOn,
    ).toEqual([]);
  });

  test("on the wire: the reconnect boots while the run holds always, not after", async () => {
    const run = await station("2.0.1");
    const sc = await launch(
      run,
      [setOption("o", "boot.onReconnect", "always"), wait("w", 100)],
      "a",
    );
    run.csms.dropConnection();
    await run.advanceInSteps(10_000, 5_000);
    expect(run.callsOf("BootNotification")).toHaveLength(1);
    await sc.stop();
    run.csms.dropConnection();
    await run.advanceInSteps(10_000, 5_000);
    expect(run.callsOf("BootNotification")).toHaveLength(1);
  });

  test("reservations.lostOn: a run makes the station forget its reservations at the reboot, and not after", async () => {
    const run = await station("2.0.1");
    const expiry = new Date(run.clock.now() + 600_000).toISOString();
    const reserve = async () => {
      const { payload } = await run.call("ReserveNow", {
        id: 7,
        expiryDateTime: expiry,
        idToken: { idToken: "TAG", type: "ISO14443" },
        evseId: 1,
      });
      expect((payload as { status: string }).status).toBe("Accepted");
    };
    const held = () => run.cp.reservationManager.getAllReservations().length;
    await reserve();
    const sc = await launch(
      run,
      [setOption("o", "reservations.lostOn", "boot"), wait("w", 300)],
      "a",
    );
    expect(run.cp.stationOptions.view().options.reservations.lostOn).toEqual([
      "boot",
    ]);
    await run.call("Reset", { type: "Immediate" });
    await run.advanceInSteps(30_000, 2_000);
    expect(held()).toBe(0);
    await sc.stop();
    expect(run.cp.stationOptions.view().options.reservations.lostOn).toEqual(
      [],
    );
    await reserve();
    await run.call("Reset", { type: "Immediate" });
    await run.advanceInSteps(30_000, 2_000);
    expect(held()).toBe(1);
  });
});
