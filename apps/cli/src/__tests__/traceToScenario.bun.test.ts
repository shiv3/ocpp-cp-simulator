// End-to-end test of `ocpp-cp-sim trace to-scenario` (#1618): the real CLI
// records a short session, converts it, and the scenario it wrote drives a
// fresh station against a fresh CSMS through the same visible steps: the
// token, the transaction start, the energy register of every meter value and
// the stop reason.
import {
  afterAll,
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLoadableScenario } from "@ocpp-cp-simulator/core/scenario/loadableScenario";
import { SCENARIO_SCHEMA_VERSION } from "@ocpp-cp-simulator/core/cp/application/scenario/types/graph";
import { TO_SCENARIO_SCHEMA_VERSION } from "@ocpp-cp-simulator/trace/toScenario/build";
import {
  startScriptedCsms,
  type ScriptedCsms,
  type ScriptedCsmsOptions,
} from "../traceReplay/__tests__/scriptedCsms";
import {
  driveStation,
  runCli,
  type Command,
} from "../traceReplay/__tests__/sessionHarness";

const dir = mkdtempSync(join(tmpdir(), "trace-to-scenario-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const servers: ScriptedCsms[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
});
const csmsWith = (o: ScriptedCsmsOptions): ScriptedCsms => {
  const s = startScriptedCsms(o);
  servers.push(s);
  return s;
};

interface Visible {
  readonly tokens: string[];
  readonly start: string[];
  readonly energy: number[];
  readonly stop: string[];
}

/** What a CSMS saw of the session: the visible steps of one transaction. */
function visible(csms: ScriptedCsms): Visible {
  const out: Visible = { tokens: [], start: [], energy: [], stop: [] };
  for (const c of csms.calls()) {
    const p = c.payload as Record<string, unknown>;
    const registerOf = (meterValue: unknown): number[] =>
      (
        meterValue as Array<{ sampledValue: Array<Record<string, unknown>> }>
      ).flatMap((m) =>
        m.sampledValue
          .filter(
            (s) =>
              (s.measurand ?? "Energy.Active.Import.Register") ===
              "Energy.Active.Import.Register",
          )
          .map((s) => Number(s.value)),
      );
    if (c.action === "Authorize")
      out.tokens.push(
        String(p.idTag ?? (p.idToken as { idToken: string }).idToken),
      );
    else if (c.action === "StartTransaction") out.start.push(String(p.idTag));
    else if (c.action === "MeterValues")
      out.energy.push(...registerOf(p.meterValue));
    else if (c.action === "StopTransaction") out.stop.push(String(p.reason));
    else if (c.action === "TransactionEvent") {
      const e = p.eventType;
      if (e === "Started")
        out.start.push((p.idToken as { idToken: string }).idToken);
      if (e === "Updated" && p.meterValue)
        out.energy.push(...registerOf(p.meterValue));
      if (e === "Ended")
        out.stop.push(
          String(
            (p.transactionInfo as { stoppedReason?: string }).stoppedReason,
          ),
        );
    }
  }
  return out;
}

const session16: readonly Command[] = [
  ["connect"],
  ["ev_plug_in", { connector: 1 }],
  ["start_transaction", { connector: 1, tagId: "TAG1" }],
  ["set_meter_value", { connector: 1, value: 500 }],
  ["send_meter_value", { connector: 1 }],
  ["set_meter_value", { connector: 1, value: 1500 }],
  ["send_meter_value", { connector: 1 }],
  ["stop_transaction", { connector: 1, reason: "EVDisconnected" }],
  ["ev_disconnected", { connector: 1 }],
];

// Each test starts several real stations and a CSMS; a loaded runner needs time.
setDefaultTimeout(30_000);

describe("trace to-scenario", () => {
  test("a recorded 1.6 session becomes a scenario that repeats its visible steps", async () => {
    const recorded = join(dir, "rec16.jsonl");
    const original = csmsWith({ subprotocol: "ocpp1.6", transactionId: 7 });
    await driveStation({
      csmsUrl: original.url,
      ocppVersion: "OCPP-1.6J",
      commands: session16,
      traceFile: recorded,
    });
    const first = visible(original);
    expect(first.energy).toEqual([500, 1500]);

    const file = join(dir, "scenario16.json");
    const converted = await runCli([
      "trace",
      "to-scenario",
      recorded,
      "--output",
      file,
    ]);
    expect(converted.code).toBe(0);
    expect(converted.stderr).toContain("Not expressed in the scenario:");
    expect(converted.stderr).toContain("BootNotification firmware");

    const scenario = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    expect(scenario.schemaVersion).toBe(SCENARIO_SCHEMA_VERSION);
    expect(TO_SCENARIO_SCHEMA_VERSION).toBe(SCENARIO_SCHEMA_VERSION);
    expect(String(scenario.description)).toContain("Not expressed:");
    const check = checkLoadableScenario(scenario);
    expect(check.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    const fresh = csmsWith({ subprotocol: "ocpp1.6", transactionId: 4242 });
    await driveStation({
      csmsUrl: fresh.url,
      ocppVersion: "OCPP-1.6J",
      commands: [["connect"], ["run_scenario_file", { connector: 1, file }]],
      extraArgs: ["--time-scale", "20"],
      until: () => visible(fresh).stop.length > 0,
    });
    const second = visible(fresh);
    expect(second.tokens).toEqual(first.tokens);
    expect(second.start).toEqual(first.start);
    expect(second.stop).toEqual(first.stop);
    // The register of every meter value of the recording is on the wire.
    expect(second.energy).toEqual(first.energy);
  });

  test("a recorded 2.0.1 session becomes a scenario that repeats its visible steps", async () => {
    const recorded = join(dir, "rec201.jsonl");
    const original = csmsWith({ subprotocol: "ocpp2.0.1" });
    await driveStation({
      csmsUrl: original.url,
      ocppVersion: "OCPP-2.0.1",
      commands: [
        ["connect"],
        ["ev_plug_in", { connector: 1 }],
        ["start_transaction", { connector: 1, tagId: "TAG201" }],
        ["set_meter_value", { connector: 1, value: 800 }],
        [
          "transaction_event",
          {
            connector: 1,
            triggerReason: "MeterValuePeriodic",
            meterValues: true,
          },
        ],
        ["stop_transaction", { connector: 1 }],
        ["ev_disconnected", { connector: 1 }],
      ],
      traceFile: recorded,
    });
    const first = visible(original);
    expect(first.start).toEqual(["TAG201"]);

    const file = join(dir, "scenario201.json");
    const converted = await runCli([
      "trace",
      "to-scenario",
      recorded,
      "-o",
      file,
    ]);
    expect(converted.code).toBe(0);
    const scenario = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    expect(
      checkLoadableScenario(scenario).diagnostics.filter(
        (d) => d.severity === "error",
      ),
    ).toEqual([]);

    const fresh = csmsWith({ subprotocol: "ocpp2.0.1" });
    await driveStation({
      csmsUrl: fresh.url,
      ocppVersion: "OCPP-2.0.1",
      commands: [["connect"], ["run_scenario_file", { connector: 1, file }]],
      extraArgs: ["--time-scale", "20"],
      until: () => visible(fresh).stop.length > 0,
    });
    const second = visible(fresh);
    expect(second.tokens).toEqual(first.tokens);
    expect(second.start).toEqual(first.start);
    expect(second.stop).toEqual(first.stop);
    expect(second.energy).toContain(800);
  });

  test("exit 2 with the reason: several stations, no transaction, unreadable file", async () => {
    const f = join(dir, "two.jsonl");
    const rec = (cp: string, action: string) =>
      JSON.stringify({
        schemaVersion: "1.1",
        ocppVersion: "1.6",
        transport: "json",
        chargePointId: cp,
        timestamp: "2026-01-01T10:00:00Z",
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: `${cp}${action}`,
        action,
        payload: {},
      });
    writeFileSync(f, [rec("A", "Heartbeat"), rec("B", "Heartbeat")].join("\n"));
    const several = await runCli(["trace", "to-scenario", f]);
    expect(several.code).toBe(2);
    expect(several.stderr).toContain('"A", "B"');
    const none = await runCli(["trace", "to-scenario", f, "--cp-id", "A"]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("no transaction to convert");
    expect(
      (await runCli(["trace", "to-scenario", join(dir, "missing.jsonl")])).code,
    ).toBe(2);
  });
});
