import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven firmware-outcome templates and the station-wide composite
// schedule (#1324). The firmware ones judge how the CSMS answers what the
// station reports after the UpdateFirmware our hook asks for.

afterEach(cleanUpHookRuns);

/** Template id and the station-sent action whose CALLERROR must fail it. */
const FOLLOW_UPS = [
  ["cert201-update-firmware-install-scheduled", "FirmwareStatusNotification"],
  ["cert201-update-firmware-download-scheduled", "FirmwareStatusNotification"],
  ["cert201-update-firmware-invalid-certificate", "SecurityEventNotification"],
  ["cert201-update-firmware-invalid-signature", "SecurityEventNotification"],
  ["cert201-update-firmware-download-failed", "FirmwareStatusNotification"],
  [
    "cert201-update-firmware-install-verification-failed",
    "FirmwareStatusNotification",
  ],
  ["cert201-update-firmware-installation-failed", "FirmwareStatusNotification"],
] as const;

describe.each(FOLLOW_UPS)("%s", (template, followUp) => {
  it("passes when the CSMS sends UpdateFirmware and answers what follows", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 60_000);

  it(`fails when the CSMS answers ${followUp} with a CALLERROR`, async () => {
    expect((await run(template, { failActions: [followUp] })).outcome).toBe(
      "FAIL",
    );
  }, 60_000);

  it("fails when the CSMS never sends UpdateFirmware", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});

describe("cert201-get-composite-schedule-station", () => {
  const template = "cert201-get-composite-schedule-station";
  it("passes when the CSMS sends GetCompositeSchedule", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS never sends it", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});
