import { describe, expect, it } from "vitest";
import { makeChargePoint } from "./chargePointFixtures";

/**
 * OCPP 1.6 §9.1.4 BlinkRepeat and §9.1.11 LightIntensity are optional keys
 * about the Charge Point's lighting, which the simulator does not have. They
 * are not supported: GetConfiguration lists them in `unknownKey` (§5.8) and
 * ChangeConfiguration answers `NotSupported` (§5.3).
 */
describe("1.6 lighting keys (§9.1.4, §9.1.11) are not supported", () => {
  it.each(["BlinkRepeat", "LightIntensity"])("%s", (key) => {
    const cp = makeChargePoint();
    const { known, unknown } = cp.configuration.readRedacted([key]);
    expect(known).toEqual([]);
    expect(unknown).toEqual([key]);
    expect(cp.configuration.applyChange(key, "50")).toBe("NotSupported");
  });
});
