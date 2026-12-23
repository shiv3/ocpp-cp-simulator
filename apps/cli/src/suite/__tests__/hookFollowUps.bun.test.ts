import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven CSMS test-case templates (#1324): a hook makes the CSMS
// send the call, and the run judges how the CSMS handles what the station
// sends next. Each template passes against a CSMS that answers, and fails
// when the CSMS answers the follow-up with a CALLERROR or never sends the call.

afterEach(cleanUpHookRuns);

/** Each template and the station message whose answer it judges. */
const CASES = [
  ["cert201-trigger-meter-values-evse", "MeterValues"],
  ["cert201-trigger-meter-values-all", "MeterValues"],
  ["cert201-trigger-transaction-event-evse", "TransactionEvent"],
  ["cert201-trigger-transaction-event-all", "TransactionEvent"],
  ["cert201-trigger-log-status", "LogStatusNotification"],
  ["cert201-trigger-firmware-status", "FirmwareStatusNotification"],
  ["cert201-trigger-heartbeat", "Heartbeat"],
] as const;

describe.each(CASES)("%s", (template, followUp) => {
  it("passes when the CSMS sends the call and answers what follows", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it(`fails when the CSMS answers ${followUp} with a CALLERROR`, async () => {
    const got = await run(template, { failActions: [followUp] });
    expect(got.outcome).toBe("FAIL");
  }, 40_000);

  it("fails when the CSMS never sends the call", async () => {
    expect((await run(template, {}, "true")).outcome).not.toBe("PASS");
  }, 40_000);
});

describe("cert201-reset-no-transaction-onidle", () => {
  const template = "cert201-reset-no-transaction-onidle";
  it("passes when the CSMS accepts the charge point after the reset", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("warns when the CSMS answers the new BootNotification Pending", async () => {
    const got = await run(template, {
      boot: (connection, attempt) => ({
        status: connection === 0 && attempt === 0 ? "Accepted" : "Pending",
        interval: 300,
      }),
    });
    expect(got.outcome).toBe("WARN");
    expect(got.verdict).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS answers the new BootNotification with a CALLERROR", async () => {
    const got = await run(template, {
      boot: (connection, attempt) => ({
        status: connection === 0 && attempt === 0 ? "Accepted" : "Error",
      }),
    });
    expect(got.outcome).not.toBe("PASS");
    expect(got.outcome).not.toBe("WARN");
  }, 40_000);

  it("fails when the CSMS never sends the call", async () => {
    expect((await run(template, {}, "true")).outcome).not.toBe("PASS");
  }, 40_000);
});
