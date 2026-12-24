import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven SetChargingProfile variants (#1324): each asks only that
// the CSMS sends the calls.

afterEach(cleanUpHookRuns);

const TEMPLATES = [
  "cert201-set-charging-profile-all-evse",
  "cert201-set-charging-profile-recurring",
  "cert201-set-charging-profile-tx-running",
  "cert201-set-charging-profile-multiple",
  "cert201-set-charging-profile-not-supported",
] as const;

describe.each(TEMPLATES)("%s", (template) => {
  it("passes when the CSMS sends the calls", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS never sends them", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});
