// The controllers of the optional functional blocks (2.0.1 Part 2
// "Referenced Components and Variables" §2.8-§2.12): GetVariables reads them,
// read-only, with the values the station really has. K05.FR.04 / F01.FR.12:
// SmartChargingCtrlr.Enabled tells the CSMS whether smart charging is
// supported.
import { afterEach, describe, expect, test } from "bun:test";
import { publishFeatureAvailability } from "../../cp/domain/device-model/variablesFeatureCtrlrs";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

type Result = {
  attributeStatus: string;
  attributeValue?: string;
  component: { name: string };
  variable: { name: string; instance?: string };
};

const ask = (component: string, name: string, instance?: string) => ({
  component: { name: component },
  variable: { name, ...(instance ? { instance } : {}) },
});

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`feature controller variables (${version})`, () => {
    test("GetVariables reports them", async () => {
      run = await runBehavior({ version, connectors: 1 });
      const answer = await run.call("GetVariables", {
        getVariableData: [
          ask("SmartChargingCtrlr", "Available"),
          ask("SmartChargingCtrlr", "Enabled"),
          ask("SmartChargingCtrlr", "RateUnit"),
          ask("SmartChargingCtrlr", "PeriodsPerSchedule"),
          ask("ReservationCtrlr", "Available"),
          ask("ReservationCtrlr", "Enabled"),
          ask("TariffCostCtrlr", "Available", "Tariff"),
          ask("TariffCostCtrlr", "Available", "Cost"),
          ask("DisplayMessageCtrlr", "Available"),
        ],
      });
      const results = (answer.payload as { getVariableResult: Result[] })
        .getVariableResult;
      expect(
        results.map((r) => [
          `${r.component.name}.${r.variable.name}${r.variable.instance ? `[${r.variable.instance}]` : ""}`,
          r.attributeStatus,
          r.attributeValue,
        ]),
      ).toEqual([
        ["SmartChargingCtrlr.Available", "Accepted", "true"],
        ["SmartChargingCtrlr.Enabled", "Accepted", "true"],
        ["SmartChargingCtrlr.RateUnit", "Accepted", "A,W"],
        ["SmartChargingCtrlr.PeriodsPerSchedule", "Accepted", "1024"],
        ["ReservationCtrlr.Available", "Accepted", "true"],
        ["ReservationCtrlr.Enabled", "Accepted", "true"],
        ["TariffCostCtrlr.Available[Tariff]", "Accepted", "false"],
        ["TariffCostCtrlr.Available[Cost]", "Accepted", "false"],
        ["DisplayMessageCtrlr.Available", "Accepted", "false"],
      ]);
    });

    test("they are read-only", async () => {
      run = await runBehavior({ version, connectors: 1 });
      const answer = await run.call("SetVariables", {
        setVariableData: [
          { ...ask("SmartChargingCtrlr", "Enabled"), attributeValue: "false" },
        ],
      });
      const [result] = (
        answer.payload as { setVariableResult: { attributeStatus: string }[] }
      ).setVariableResult;
      expect(result?.attributeStatus).toBe("Rejected");
    });
  });
}

test("a capability profile without SetChargingProfile or ReserveNow reports the block unavailable (#618)", () => {
  const values = new Map<string, string>();
  publishFeatureAvailability(
    { defineRuntimeKey: (name, value) => values.set(name, value) },
    (action) => action === "SetChargingProfile" || action === "ReserveNow",
  );
  expect(Object.fromEntries(values)).toEqual({
    SmartChargingCtrlrAvailable: "false",
    SmartChargingCtrlrEnabled: "false",
    ReservationCtrlrAvailable: "false",
    ReservationCtrlrEnabled: "false",
  });
});
