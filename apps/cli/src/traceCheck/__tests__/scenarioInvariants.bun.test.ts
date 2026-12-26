// The invariant checker (#1227) over bundled scenario templates run on a
// VirtualClock with real timestamps: an AC 11 kW three-phase session, a DC
// 150 kW session into a 60 kWh battery that tapers from 20 % SoC, and a
// CSMS-applied limit change mid-session. The CSMS configures the sampled
// measurands and the interval on the wire, so the checker reads them from the
// trace like any other recorded session.
import { afterEach, describe, expect, test } from "bun:test";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type { BehaviorRun } from "@ocpp-cp-simulator/core/test/behavior/runBehavior";
import { checkTraceInvariants } from "@ocpp-cp-simulator/trace/invariants/checkTraceInvariants";
import {
  INVARIANT_IDS,
  type CheckResult,
  type InvariantId,
} from "@ocpp-cp-simulator/trace/invariants/types";
import { recordTemplate, type RecordedSession } from "./recordSession";

const MEASURANDS =
  "Energy.Active.Import.Register,Power.Active.Import,Power.Offered,Current.Import,Voltage,SoC";
const CAPACITY_WH = 60_000; // the templates' batteryCapacityKwh

const ac11 = (cp: ChargePoint) => {
  const c = cp.getConnector(1)!;
  c.evSettings = {
    ...c.evSettings,
    maxChargingPowerKw: 11,
    currentType: "AC",
    phases: 3,
    voltageV: 230,
  };
};
const dc150 = (cp: ChargePoint) => {
  const c = cp.getConnector(1)!;
  c.evSettings = {
    ...c.evSettings,
    maxChargingPowerKw: 150,
    currentType: "DC",
    voltageV: 400,
    chargingCurve: [
      { socPercent: 0, powerFraction: 1 },
      { socPercent: 20, powerFraction: 1 },
      { socPercent: 80, powerFraction: 0.3 },
      { socPercent: 100, powerFraction: 0.05 },
    ],
  };
};
const charger = (maxDeliveryPowerW: number) => ({
  chargerCapabilities: { connectors: [{ connectorId: 1, maxDeliveryPowerW }] },
});
const sampling16 = async (run: BehaviorRun) => {
  await run.call("ChangeConfiguration", {
    key: "MeterValuesSampledData",
    value: MEASURANDS,
  });
  await run.call("ChangeConfiguration", {
    key: "MeterValueSampleInterval",
    value: "10",
  });
};
const sampling201 = async (run: BehaviorRun) => {
  await run.call("SetVariables", {
    setVariableData: [
      {
        component: { name: "SampledDataCtrlr" },
        variable: { name: "TxUpdatedMeasurands" },
        attributeValue: MEASURANDS,
      },
      {
        component: { name: "SampledDataCtrlr" },
        variable: { name: "TxUpdatedInterval" },
        attributeValue: "10",
      },
    ],
  });
  run.cp.evPlugIn(1);
};

let session: RecordedSession | undefined;
afterEach(async () => {
  await session?.run.dispose();
  session = undefined;
});

function violations(result: CheckResult): string[] {
  return result.violations.map(
    (v) =>
      `${v.invariant}: ${v.message} (records ${v.records.map((r) => r.index + 1).join(", ")})`,
  );
}

function expectChecked(result: CheckResult, ids: readonly InvariantId[]): void {
  for (const id of ids)
    expect({ id, checked: result.summary[id].checked > 0 }).toEqual({
      id,
      checked: true,
    });
}

describe("bundled scenarios satisfy the trace invariants (#1227)", () => {
  test("AC 11 kW three-phase: full-charging-cycle on OCPP 1.6", async () => {
    session = await recordTemplate("full-charging-cycle", {
      version: "1.6",
      runMs: 320_000,
      beforeConnect: ac11,
      transportOptions: charger(11_000),
      setup: sampling16,
    });
    const result = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
      maxPowerW: 11_000,
    });
    expect(violations(result)).toEqual([]);
    expectChecked(result, INVARIANT_IDS);
  }, 60_000);

  test("AC 11 kW on OCPP 2.0.1: a scenario start with the cable in samples power while the register moves", async () => {
    session = await recordTemplate("full-charging-cycle-201", {
      version: "2.0.1",
      runMs: 320_000,
      beforeConnect: ac11,
      transportOptions: charger(11_000),
      setup: sampling201,
    });
    const result = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
      maxPowerW: 11_000,
    });
    expect(violations(result)).toEqual([]);
    expectChecked(result, ["energy.integral"]);
  }, 60_000);

  test("DC 150 kW into 60 kWh, tapering from 20 % SoC", async () => {
    session = await recordTemplate("full-charging-cycle", {
      version: "1.6",
      runMs: 320_000,
      beforeConnect: dc150,
      transportOptions: charger(150_000),
      setup: sampling16,
    });
    const result = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
      maxPowerW: 150_000,
    });
    expect(violations(result)).toEqual([]);
    expectChecked(result, [
      "energy.integral",
      "soc.consistent",
      "limit.power",
      "electrical.phases",
      "meter.timestamps",
    ]);
    // The taper is in the trace: the last power sample is below the first.
    const powers = session.records
      .filter((r) => r.action === "MeterValues" && r.direction === "cp-to-csms")
      .map((r) =>
        Number(
          (
            r.payload as {
              meterValue: {
                sampledValue: { measurand: string; value: string }[];
              }[];
            }
          ).meterValue[0].sampledValue.find(
            (s) => s.measurand === "Power.Active.Import",
          )?.value,
        ),
      )
      .filter((p) => p > 0);
    expect(powers[powers.length - 1]).toBeLessThan(powers[0] * 0.95);
  }, 60_000);

  test("AC 11 kW three-phase on OCPP 2.0.1: an Updated at every TxUpdatedInterval (E02.FR.10)", async () => {
    session = await recordTemplate("full-charging-cycle-201", {
      version: "2.0.1",
      runMs: 320_000,
      beforeConnect: ac11,
      transportOptions: charger(11_000),
      setup: sampling201,
      drive: async (run) => {
        await run.advanceInSteps(1000, 1000);
        run.cp.updateConnectorStatus(1, OCPPStatus.Charging);
      },
    });
    const result = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
      maxPowerW: 11_000,
    });
    expect(violations(result)).toEqual([]);
    expectChecked(result, ["energy.integral", "meter.timestamps"]);
  }, 60_000);

  test("a TxProfile lowers the limit mid-session and a clear lifts it", async () => {
    session = await recordTemplate("full-charging-cycle", {
      version: "1.6",
      runMs: 320_000,
      beforeConnect: ac11,
      transportOptions: charger(11_000),
      setup: sampling16,
      drive: async (run) => {
        await run.advanceInSteps(100_000, 1000);
        await run.call("SetChargingProfile", {
          connectorId: 1,
          csChargingProfiles: {
            chargingProfileId: 9,
            transactionId: 1,
            stackLevel: 0,
            chargingProfilePurpose: "TxProfile",
            chargingProfileKind: "Relative",
            chargingSchedule: {
              chargingRateUnit: "W",
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 7_000 }],
            },
          },
        });
        await run.advanceInSteps(100_000, 1000);
        await run.call("ClearChargingProfile", { id: 9 });
      },
    });
    const result = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
    });
    expect(violations(result)).toEqual([]);
    // The profile was in force for some samples, and they were held to it.
    const limited = session.records.filter(
      (r) => r.action === "SetChargingProfile",
    );
    expect(limited).toHaveLength(2);
    expect(result.summary["limit.power"].checked).toBeGreaterThan(30);
  }, 60_000);
});

/**
 * Sessions that violate an invariant today (see the PR): each is checked with
 * that invariant left out, and asserted to still fail it, so a fix must move
 * the case up into the suite above.
 */
describe("known violations (#1227): checked without the failing invariant", () => {
  const known = async (
    id: string,
    invariant: InvariantId,
    options: Parameters<typeof recordTemplate>[1],
  ): Promise<void> => {
    session = await recordTemplate(id, options);
    const others = INVARIANT_IDS.filter((i) => i !== invariant);
    const rest = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
      only: others,
    });
    expect(violations(rest)).toEqual([]);
    const failing = checkTraceInvariants(session.records, {
      batteryCapacityWh: CAPACITY_WH,
      only: [invariant],
    });
    expect(failing.summary[invariant].violations).toBeGreaterThan(0);
  };

  test(
    "no charger cap: the auto-meter's fixed increment outruns the reported 150 kW",
    () =>
      known("full-charging-cycle", "energy.integral", {
        version: "1.6",
        runMs: 320_000,
        setup: sampling16,
      }),
    60_000,
  );

  test(
    "a vehicle below the charger cap: energy follows the 22 kW cap, power reads the 11 kW vehicle",
    () =>
      known("full-charging-cycle", "energy.integral", {
        version: "1.6",
        runMs: 320_000,
        beforeConnect: ac11,
        transportOptions: charger(22_000),
        setup: sampling16,
      }),
    60_000,
  );
});
