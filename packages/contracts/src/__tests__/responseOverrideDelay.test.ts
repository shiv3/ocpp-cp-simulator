import { describe, expect, it } from "vitest";

import { METHODS } from "../methods";

// set_response_override only arms an override, so its delayMs follows the
// core bound (RESPONSE_OVERRIDE_MAX_DELAY_MS, 600000 ms), not the 25 s wait
// bound of send_raw_frame / wait_for.

const params = (delayMs: number) => ({
  action: "Reset",
  mode: "delay",
  status: "Accepted",
  delayMs,
});

describe("set_response_override delayMs bound", () => {
  it.each([0, 25_000, 30_000, 600_000])("accepts %d", (delayMs) => {
    expect(
      METHODS.set_response_override.params.safeParse(params(delayMs)).success,
    ).toBe(true);
  });

  it.each([-1, 600_001, 1.5])("refuses %d", (delayMs) => {
    expect(
      METHODS.set_response_override.params.safeParse(params(delayMs)).success,
    ).toBe(false);
  });
});
