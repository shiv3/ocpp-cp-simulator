import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven charging-profile templates and the replaced firmware update
// (#1324). The charging-profile ones ask only that the CSMS sends the calls;
// the firmware one also judges how the CSMS answers every status that follows.

afterEach(cleanUpHookRuns);

const CALL_ONLY = [
  "cert201-set-charging-profile-tx-no-transaction",
  "cert201-set-charging-profile-station-max",
  "cert201-set-charging-profile-replace",
  "cert201-clear-charging-profile-by-criteria",
  "cert201-clear-charging-profile-unknown",
] as const;

describe.each(CALL_ONLY)("%s", (template) => {
  it("passes when the CSMS sends the calls", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS never sends them", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});

describe("cert201-update-firmware-accepted-canceled", () => {
  const template = "cert201-update-firmware-accepted-canceled";
  it("passes when the CSMS sends both UpdateFirmware calls and answers every status", async () => {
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
