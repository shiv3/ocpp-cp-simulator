import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven smart-charging and firmware templates (#1324). The smart
// charging ones ask only that the CSMS sends the calls; the firmware one also
// judges how the CSMS answers every FirmwareStatusNotification that follows.

afterEach(cleanUpHookRuns);

const CALL_ONLY = [
  "cert201-set-charging-profile-tx-default",
  "cert201-clear-charging-profile-by-id",
  "cert201-get-composite-schedule-evse",
] as const;

describe.each(CALL_ONLY)("%s", (template) => {
  it("passes when the CSMS sends the calls", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS never sends them", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});

describe("cert201-update-firmware-installed", () => {
  const template = "cert201-update-firmware-installed";
  it("passes when the CSMS sends UpdateFirmware and answers every status", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 60_000);

  it("fails when the CSMS answers FirmwareStatusNotification with a CALLERROR", async () => {
    expect(
      (await run(template, { failActions: ["FirmwareStatusNotification"] }))
        .outcome,
    ).toBe("FAIL");
  }, 60_000);

  it("fails when the CSMS never sends UpdateFirmware", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});
