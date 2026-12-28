import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunSqliteDatabase } from "../../cp/infrastructure/persistence/BunSqliteDatabase";
import { StationOptionError } from "../../cp/domain/charge-point/StationOptionsControl";
import type { ActiveChargingProfile } from "../../cp/domain/connector/Connector";
import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
} from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";

/**
 * Station options: the value in force of each option and its layer, a runtime
 * write in force at the next decision (no reboot), a refused value changes
 * nothing, removing a runtime value shows the layer below again.
 */

let runs: BehaviorRun[] = [];
afterEach(async () => {
  for (const r of runs) await r.dispose();
  runs = [];
});

async function station(
  version: "1.6" | "2.0.1",
  transportOptions: Record<string, unknown> = {},
): Promise<BehaviorRun> {
  const run = await runBehavior({
    version,
    transportOptions: transportOptions as never,
  });
  runs.push(run);
  return run;
}

const stationMax = (): ActiveChargingProfile => ({
  chargingProfileId: 1,
  connectorId: 0,
  stackLevel: 0,
  chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
  chargingProfileKind: ChargingProfileKindType.Absolute,
  chargingRateUnit: ChargingRateUnitType.W,
  chargingSchedulePeriods: [{ startPeriod: 0, limit: 7000 }],
});

describe("station options", () => {
  test("defaults, and the layer of a value set at creation", async () => {
    const run = await station("1.6", { bootOnReconnect: "always" });
    const { options, sources } = run.cp.stationOptions.view();
    expect(options.boot.onReconnect).toBe("always");
    expect(options.meter).toEqual({
      decimalSeparator: ".",
      emptyMeterValues: false,
    });
    expect(options.smartCharging.profilesLostOn).toEqual([]);
    expect(sources["boot.onReconnect"]).toBe("create");
    expect(sources["meter.decimalSeparator"]).toBe("default");
  });

  test("a runtime write is in force at once and remove shows the layer below", async () => {
    const run = await station("1.6", { bootOnReconnect: "always" });
    run.cp.stationOptions.set("runtime", { boot: { onReconnect: "never" } });
    expect(run.cp.bootOnReconnect).toBe("never");
    expect(run.cp.stationOptions.view().sources["boot.onReconnect"]).toBe(
      "runtime",
    );
    run.cp.stationOptions.set("scenario", { boot: { onReconnect: "spec" } });
    expect(run.cp.bootOnReconnect).toBe("spec");
    run.cp.stationOptions.remove("scenario", ["boot.onReconnect"]);
    expect(run.cp.bootOnReconnect).toBe("never");
    run.cp.stationOptions.remove("runtime", ["boot.onReconnect"]);
    expect(run.cp.bootOnReconnect).toBe("always");
  });

  test("a reconnect follows the option written at runtime", async () => {
    const run = await station("2.0.1");
    run.csms.dropConnection();
    await run.advanceInSteps(10_000, 5_000);
    expect(run.callsOf("BootNotification")).toHaveLength(0);
    run.cp.stationOptions.set("runtime", { boot: { onReconnect: "always" } });
    run.csms.dropConnection();
    await run.advanceInSteps(10_000, 5_000);
    expect(run.callsOf("BootNotification")).toHaveLength(1);
  });

  test("a value the version refuses changes nothing", async () => {
    const run = await station("2.0.1");
    expect(() =>
      run.cp.stationOptions.set("runtime", {
        meter: { decimalSeparator: "," },
        boot: { onReconnect: "never" },
      }),
    ).toThrow(StationOptionError);
    expect(run.cp.bootOnReconnect).toBe("spec");
    expect(run.cp.meterQuirks.decimalSeparator).toBe(".");
  });

  test("a meter option is in force for the next sample", async () => {
    const run = await station("1.6");
    run.cp.stationOptions.set("runtime", { meter: { decimalSeparator: "," } });
    expect(run.cp.meterQuirks.decimalSeparator).toBe(",");
  });

  test("the next MeterValues frame has the decimal comma", async () => {
    const run = await station("1.6");
    run.cp.configuration.applyChange(
      "MeterValuesSampledData",
      "Energy.Active.Import.Register,Current.Import",
    );
    run.cp.sendMeterValue(1);
    await run.settle();
    const values = (frame: { payload: unknown }) =>
      JSON.stringify(frame.payload);
    expect(values(run.callsOf("MeterValues").at(-1)!)).toContain(
      '"value":"0.0"',
    );
    run.cp.stationOptions.set("runtime", { meter: { decimalSeparator: "," } });
    const before = run.callsOf("MeterValues").length;
    run.cp.sendMeterValue(1);
    await run.settle();
    const sent = run.callsOf("MeterValues");
    expect(sent.length).toBeGreaterThan(before);
    const decimals = (
      sent.at(-1)!.payload as {
        meterValue: { sampledValue: { value: string }[] }[];
      }
    ).meterValue.flatMap((m) => m.sampledValue.map((v) => String(v.value)));
    expect(decimals.some((v) => /^\d+,\d+$/.test(v))).toBe(true);
  });

  describe("the 2.x key BootOnReconnect", () => {
    test("a write of another option does not undo a key the CSMS wrote", async () => {
      const run = await station("2.0.1");
      run.cp.configuration.applyChange("BootOnReconnect", "true");
      run.cp.stationOptions.set("runtime", {
        meter: { emptyMeterValues: true },
      });
      run.cp.stationOptions.set("runtime", {
        status: { ocpp2Cadence: "everyChange" },
      });
      expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(true);
      run.csms.dropConnection();
      await run.advanceInSteps(10_000, 5_000);
      expect(run.callsOf("BootNotification")).toHaveLength(1);
    });

    test("the view gives the mode in force and says it comes from the key", async () => {
      const run = await station("2.0.1");
      expect(run.cp.stationOptions.view().sources["boot.onReconnect"]).toBe(
        "default",
      );
      run.cp.configuration.applyChange("BootOnReconnect", "true");
      const view = run.cp.stationOptions.view();
      expect(view.options.boot.onReconnect).toBe("always");
      expect(view.sources["boot.onReconnect"]).toBe("configuration");
    });

    test("the later write wins, option or key", async () => {
      const run = await station("2.0.1");
      run.cp.stationOptions.set("runtime", { boot: { onReconnect: "always" } });
      expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(true);
      expect(run.cp.stationOptions.view().sources["boot.onReconnect"]).toBe(
        "runtime",
      );
      run.cp.configuration.applyChange("BootOnReconnect", "false");
      const view = run.cp.stationOptions.view();
      expect(view.options.boot.onReconnect).toBe("spec");
      expect(view.sources["boot.onReconnect"]).toBe("configuration");
      run.cp.stationOptions.set("runtime", { boot: { onReconnect: "never" } });
      expect(run.cp.stationOptions.view().options.boot.onReconnect).toBe(
        "never",
      );
    });

    test("an option written with the value its layer has still wins over an earlier key write", async () => {
      for (const mode of ["spec", "never"] as const) {
        const run = await station("2.0.1");
        run.cp.configuration.applyChange("BootOnReconnect", "true");
        expect(run.cp.stationOptions.view().options.boot.onReconnect).toBe(
          "always",
        );
        run.cp.stationOptions.set("runtime", { boot: { onReconnect: mode } });
        const view = run.cp.stationOptions.view();
        expect(view.options.boot.onReconnect).toBe(mode);
        expect(view.sources["boot.onReconnect"]).toBe("runtime");
        expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(false);
        run.csms.dropConnection();
        await run.advanceInSteps(10_000, 5_000);
        expect(run.callsOf("BootNotification")).toHaveLength(0);
      }
    });

    test("remove of a runtime spec after a key write puts the key back in step", async () => {
      const run = await station("2.0.1");
      run.cp.stationOptions.set("runtime", { boot: { onReconnect: "spec" } });
      run.cp.configuration.applyChange("BootOnReconnect", "true");
      run.cp.stationOptions.remove("runtime", ["boot.onReconnect"]);
      const view = run.cp.stationOptions.view();
      expect(view.options.boot.onReconnect).toBe("spec");
      expect(view.sources["boot.onReconnect"]).toBe("default");
      expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(false);
    });

    test("removing the runtime value follows the layer below, not the old key", async () => {
      const run = await station("2.0.1");
      run.cp.configuration.applyChange("BootOnReconnect", "true");
      run.cp.stationOptions.set("runtime", { boot: { onReconnect: "never" } });
      run.cp.stationOptions.remove("runtime", ["boot.onReconnect"]);
      const view = run.cp.stationOptions.view();
      expect(view.options.boot.onReconnect).toBe("spec");
      expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(false);
    });

    test("an option written at runtime is not stored: a restart on the database forgets it, a CSMS write of the key stays", async () => {
      const dir = mkdtempSync(join(tmpdir(), "opts-"));
      const path = join(dir, "state.db");
      try {
        let db = BunSqliteDatabase.open(path);
        let run = await runBehavior({ version: "2.0.1", database: db });
        run.cp.stationOptions.set("runtime", {
          boot: { onReconnect: "always" },
        });
        expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(true);
        await run.dispose();
        db.close();

        db = BunSqliteDatabase.open(path);
        run = await runBehavior({ version: "2.0.1", database: db });
        expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(false);
        expect(run.cp.stationOptions.view().options.boot.onReconnect).toBe(
          "spec",
        );
        run.cp.configuration.applyChange("BootOnReconnect", "true");
        await run.dispose();
        db.close();

        db = BunSqliteDatabase.open(path);
        run = await runBehavior({ version: "2.0.1", database: db });
        expect(run.cp.configuration.getBoolean("BootOnReconnect")).toBe(true);
        expect(run.cp.stationOptions.view().options.boot.onReconnect).toBe(
          "always",
        );
        await run.dispose();
        db.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  test("profilesLostOn written at runtime: connectionLoss forgets, empty keeps", async () => {
    const run = await station("2.0.1");
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    run.cp.stationOptions.set("runtime", {
      smartCharging: { profilesLostOn: ["connectionLoss"] },
    });
    run.cp.disconnect();
    await run.settle();
    expect(run.cp.stationProfiles.all()).toHaveLength(0);

    run.cp.connect();
    await run.advanceInSteps(5_000, 5_000);
    run.cp.applyChargingProfile(stationMax(), "SetChargingProfile");
    run.cp.stationOptions.set("runtime", {
      smartCharging: { profilesLostOn: [] },
    });
    run.cp.disconnect();
    await run.settle();
    expect(run.cp.stationProfiles.all()).toHaveLength(1);
  });
});
