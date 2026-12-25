import { describe, expect, it } from "bun:test";
import { answerTo, startMockCsms, type OcppFrame } from "./mockCsms";
import { bootedChargePoint } from "./stationHarness";

/**
 * TariffCostCtrlr (OCPP 2.0.1 Part 2 §2.10) through the real handler: opt-in
 * by `chargerCapabilities.tariffCost`; without it the variables stay unknown,
 * as before the device model listed them.
 */

const tariffVariables = [
  { component: { name: "TariffCostCtrlr" }, variable: { name: "Currency" } },
  {
    component: { name: "TariffCostCtrlr" },
    variable: { name: "TariffFallbackMessage" },
  },
  {
    component: { name: "TariffCostCtrlr" },
    variable: { name: "Available", instance: "Tariff" },
  },
];

async function getVariables(
  csms: ReturnType<typeof startMockCsms>,
  id: string,
): Promise<OcppFrame> {
  csms.send([2, id, "GetVariables", { getVariableData: tariffVariables }]);
  return csms.waitForFrame(answerTo(id));
}

describe("OCPP 2.0.1 TariffCostCtrlr", () => {
  it("answers UnknownVariable on a station without chargerCapabilities.tariffCost", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP201-NOTARIFF", "OCPP-2.0.1");
    try {
      const answer = await getVariables(csms, "gv-1");
      const results = (
        answer[2] as {
          getVariableResult: Array<{ attributeStatus: string }>;
        }
      ).getVariableResult;
      // Available[Tariff] is reported (false) by every station, as before.
      expect(results.map((r) => r.attributeStatus)).toEqual([
        "UnknownVariable",
        "UnknownVariable",
        "Accepted",
      ]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  it("publishes the variables and takes SetVariables of the ReadWrite ones (I04.FR.02, I05.FR.01)", async () => {
    const csms = startMockCsms();
    const cp = await bootedChargePoint(csms, "CP201-TARIFF", "OCPP-2.0.1", {
      chargerCapabilities: {
        connectors: [],
        tariffCost: { currency: "JPY", tariffFallbackMessage: "40 JPY/kWh" },
      },
    });
    try {
      const first = await getVariables(csms, "gv-2");
      expect(
        (first[2] as { getVariableResult: unknown[] }).getVariableResult,
      ).toMatchObject([
        { attributeStatus: "Accepted", attributeValue: "JPY" },
        { attributeStatus: "Accepted", attributeValue: "40 JPY/kWh" },
        { attributeStatus: "Accepted", attributeValue: "true" },
      ]);

      csms.send([
        2,
        "sv-1",
        "SetVariables",
        {
          setVariableData: [
            {
              component: { name: "TariffCostCtrlr" },
              variable: { name: "TotalCostFallbackMessage" },
              attributeValue: "See your invoice",
            },
            {
              component: { name: "TariffCostCtrlr" },
              variable: { name: "Currency" },
              attributeValue: "yen",
            },
            {
              component: { name: "TariffCostCtrlr" },
              variable: { name: "Enabled", instance: "Cost" },
              attributeValue: "false",
            },
          ],
        },
      ]);
      const set = await csms.waitForFrame(answerTo("sv-1"));
      expect(
        (
          set[2] as {
            setVariableResult: Array<{ attributeStatus: string }>;
          }
        ).setVariableResult.map((r) => r.attributeStatus),
      ).toEqual(["Accepted", "Rejected", "Rejected"]);
      expect(cp.configuration.getString("TotalCostFallbackMessage")).toBe(
        "See your invoice",
      );
      expect(cp.configuration.getString("TariffCostCurrency")).toBe("JPY");
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
