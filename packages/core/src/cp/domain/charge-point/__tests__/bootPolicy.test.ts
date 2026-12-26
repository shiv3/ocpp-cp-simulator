import { describe, expect, it } from "vitest";

import { chargerCapabilitiesSchema } from "@ocpp-cp-simulator/contracts/chargerCapabilities";
import { chargerCapabilitiesProblem } from "../ChargerCapabilities";
import { bootPolicyProblem } from "../bootPolicy";

describe("chargerCapabilities.boot: what is refused when the station is made", () => {
  it("accepts the documented shapes", () => {
    expect(bootPolicyProblem({})).toBeNull();
    expect(bootPolicyProblem({ mode: "untilTrigger" })).toBeNull();
    expect(bootPolicyProblem({ mode: "normal", delayMs: 5_000 })).toBeNull();
  });

  it.each([
    [[], /must be an object/],
    [{ statusFirst: true }, /statusFirst is not a field/],
    [{ mode: "never" }, /boot\.mode must be/],
    [{ delayMs: -1 }, /delayMs must be an integer/],
    [{ delayMs: 1.5 }, /delayMs must be an integer/],
    [{ delayMs: 3_600_001 }, /delayMs must be an integer/],
    [{ mode: "untilTrigger", delayMs: 100 }, /does not go with mode/],
  ])("refuses %j", (block, message) => {
    expect(bootPolicyProblem(block)).toMatch(message);
  });

  it("is reported with the path, and the schema agrees", () => {
    expect(
      chargerCapabilitiesProblem({ connectors: [], boot: { delayMs: -5 } }),
    ).toMatch(/^chargerCapabilities boot\.delayMs/);
    const parse = (boot: unknown) =>
      chargerCapabilitiesSchema.safeParse({ connectors: [], boot }).success;
    expect(parse({ mode: "untilTrigger" })).toBe(true);
    expect(parse({ mode: "untilTrigger", delayMs: 5 })).toBe(false);
    expect(parse({ nope: 1 })).toBe(false);
  });
});
