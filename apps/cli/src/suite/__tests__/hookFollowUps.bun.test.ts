import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

// The hook-driven CSMS test-case templates (#1324): a hook makes the CSMS
// send the call, and the run judges how the CSMS handles what the station
// sends next. Each template passes against a CSMS that answers, and fails
// when the CSMS answers the follow-up with a CALLERROR or never sends the call.

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** One command that serves every hook name: post the call the suite names. */
function genericHook(server: ScriptedCsms): string {
  const base = server.url.replace("ws://", "http://").replace(/\/$/, "");
  return `printf '{"action":"%s","payload":%s}' "$OCPP_CALL_ACTION" "$OCPP_CALL_PAYLOAD" | curl -fsS -X POST -H 'Content-Type: application/json' --data-binary @- ${base}/call`;
}

async function run(
  template: string,
  options: Partial<Parameters<typeof startScriptedCsms>[0]> = {},
  hook?: string,
): Promise<{
  outcome: string;
  verdict?: string;
  assertions?: Array<{ id: string; status: string }>;
}> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: true,
    callEndpoint: true,
    ...options,
  });
  servers.push(server);
  const dir = mkdtempSync(join(tmpdir(), "hook-follow-ups-"));
  dirs.push(dir);
  const profile = join(dir, "profile.json");
  writeFileSync(
    profile,
    JSON.stringify({
      id_tokens: { valid: "HOOK-VALID" },
      hooks_timeout: 5,
      // A run whose call never comes ends here, not at the default limit.
      default_timeout: 15,
      hooks: { default: hook ?? genericHook(server) },
    }),
  );
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "HK01",
      "--ocpp-version",
      "OCPP-2.0.1",
      "--select",
      template,
      "--profile",
      profile,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as {
    results: Array<{
      outcome: string;
      verdict?: string;
      assertions?: Array<{ id: string; status: string }>;
    }>;
  };
  return json.results[0];
}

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
