import { describe, expect, it } from "vitest";

import {
  dcEfficiencyFor,
  maxDeliveryPowerWFor,
  meterRealismFor,
  uniformChargerCapabilities,
  type ChargerCapabilities,
} from "../ChargerCapabilities";

const capabilities = {
  connectors: [
    { connectorId: 1, maxDeliveryPowerW: 22_000, dcEfficiency: 0.95 },
    { connectorId: 2, maxDeliveryPowerW: 7_400 },
  ],
} as unknown as ChargerCapabilities;

describe("ChargerCapabilities lookups (#327)", () => {
  it("finds the cap and efficiency of a listed connector", () => {
    expect(maxDeliveryPowerWFor(capabilities, 1)).toBe(22_000);
    expect(maxDeliveryPowerWFor(capabilities, 2)).toBe(7_400);
    expect(dcEfficiencyFor(capabilities, 1)).toBe(0.95);
  });

  it("leaves a connector that is not listed, or has no such field, uncapped", () => {
    expect(maxDeliveryPowerWFor(capabilities, 3)).toBeUndefined();
    expect(dcEfficiencyFor(capabilities, 2)).toBeUndefined();
    expect(meterRealismFor(capabilities, 1)).toBeUndefined();
  });

  it("returns nothing when the station declares no capabilities", () => {
    expect(maxDeliveryPowerWFor(undefined, 1)).toBeUndefined();
    expect(dcEfficiencyFor(undefined, 1)).toBeUndefined();
    expect(meterRealismFor(undefined, 1)).toBeUndefined();
  });

  it("builds identical connectors numbered from 1, capped at kW converted to watts", () => {
    expect(uniformChargerCapabilities(3, 11)).toEqual({
      connectors: [
        { connectorId: 1, maxDeliveryPowerW: 11_000 },
        { connectorId: 2, maxDeliveryPowerW: 11_000 },
        { connectorId: 3, maxDeliveryPowerW: 11_000 },
      ],
    });
    expect(uniformChargerCapabilities(0, 11).connectors).toEqual([]);
  });
});
