import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

// The templates that send station-initiated messages and judge only the
// CSMS's answers (#1213): each passes against a CSMS that answers everything,
// and fails when the CSMS answers one of the judged messages with a CALLERROR.

const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

interface Case {
  readonly id: string;
  readonly version: "OCPP-1.6J" | "OCPP-2.0.1";
  /** Each action, answered with a CALLERROR in a run of its own, fails it. */
  readonly fails: readonly string[];
}

const CASES: readonly Case[] = [
  {
    id: "cert201-lock-failure-event",
    version: "OCPP-2.0.1",
    fails: ["NotifyEvent"],
  },
  {
    id: "cert201-alert-event-hardwired-monitor",
    version: "OCPP-2.0.1",
    fails: ["NotifyEvent"],
  },
  {
    id: "cert201-alert-event-write-only",
    version: "OCPP-2.0.1",
    fails: ["NotifyEvent"],
  },
  {
    id: "cert201-alert-event-cleared",
    version: "OCPP-2.0.1",
    fails: ["NotifyEvent"],
  },
  {
    id: "cert201-external-limit-set",
    version: "OCPP-2.0.1",
    fails: ["NotifyChargingLimit"],
  },
  {
    id: "cert201-external-limit-cleared",
    version: "OCPP-2.0.1",
    fails: ["ClearedChargingLimit"],
  },
  {
    id: "cert201-external-limit-cleared-transaction",
    version: "OCPP-2.0.1",
    fails: ["ClearedChargingLimit", "TransactionEvent"],
  },
  {
    id: "cert201-custom-data",
    version: "OCPP-2.0.1",
    fails: ["StatusNotification", "TransactionEvent"],
  },
  {
    id: "cert201-transaction-start-ev-detected",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-ev-connect-timeout",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-ev-departed",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-energy-transfer-ended",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-suspended-ev",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-local-authorized",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-start-ev-not-ready",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-seqno-restart",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-ev-side-disconnect-suspend",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent", "StatusNotification", "NotifyEvent"],
  },
  {
    id: "cert201-clock-aligned-values-transaction",
    version: "OCPP-2.0.1",
    fails: ["MeterValues", "NotifyEvent", "TransactionEvent"],
  },
  {
    id: "cert201-clock-aligned-values-ended",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-clock-aligned-values-signed",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-begin-meter-value",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-begin-evse-unknown",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-sampled-values-updated",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-sampled-values-ended",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-sampled-values-signed",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert16-diagnostics-status-notification",
    version: "OCPP-1.6J",
    fails: ["DiagnosticsStatusNotification"],
  },
  {
    id: "cert16-firmware-status-notification",
    version: "OCPP-1.6J",
    fails: ["FirmwareStatusNotification"],
  },
  {
    id: "cert16-transaction-delivered-late",
    version: "OCPP-1.6J",
    fails: ["StartTransaction", "StopTransaction"],
  },
  {
    id: "cert16-time-notation",
    version: "OCPP-1.6J",
    fails: ["StatusNotification", "MeterValues", "Heartbeat"],
  },
  {
    id: "cert201-transaction-start-power-path-closed",
    version: "OCPP-2.0.1",
    fails: [
      "Authorize",
      "StatusNotification",
      "NotifyEvent",
      "TransactionEvent",
    ],
  },
  {
    id: "cert201-transaction-start-energy-transfer",
    version: "OCPP-2.0.1",
    fails: ["Authorize", "TransactionEvent"],
  },
  {
    id: "cert201-transaction-start-data-signed",
    version: "OCPP-2.0.1",
    fails: ["Authorize", "TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-ev-side-deauthorized",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent"],
  },
  {
    id: "cert201-transaction-stop-ev-disconnected-station-side",
    version: "OCPP-2.0.1",
    fails: ["TransactionEvent", "StatusNotification", "NotifyEvent"],
  },
];

async function run(
  c: Case,
  failActions: readonly string[],
  authorizeStatus?: string,
  answerWith?: Readonly<Record<string, unknown>>,
): Promise<{ outcome: string; actions: string[]; failed: string[] }> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: c.version === "OCPP-2.0.1",
    failActions,
    ...(authorizeStatus ? { authorizeStatus } : {}),
    ...(answerWith ? { answerWith } : {}),
  });
  servers.push(server);
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "SC01",
      "--ocpp-version",
      c.version,
      "--select",
      c.id,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as {
    results: Array<{
      templateId: string;
      outcome: string;
      assertions?: Array<{ id: string; status: string }>;
    }>;
  };
  // `--select` matches by prefix: keep the one template under test.
  const mine = json.results.filter((r) => r.templateId === c.id);
  expect(mine).toHaveLength(1);
  return {
    outcome: mine[0].outcome,
    actions: server.actions.flat(),
    failed: (mine[0].assertions ?? [])
      .filter((a) => a.status === "failed")
      .map((a) => a.id),
  };
}

describe.each(CASES)("$id", (c) => {
  it("passes against a CSMS that answers every message", async () => {
    const got = await run(c, []);
    expect(got.outcome).toBe("PASS");
  }, 40_000);

  it.each(c.fails)(
    "fails when the CSMS answers %s with a CALLERROR",
    async (action) => {
      const got = await run(c, [action]);
      expect(got.actions).toContain(action);
      expect(got.outcome).toBe("FAIL");
    },
    40_000,
  );
});

// The templates that authorize the profile's valid token first: a CSMS that
// does not accept it fails them (C01.FR.07, as in the authorize templates).
describe.each(CASES.filter((c) => c.fails.includes("Authorize")))(
  "$id",
  (c) => {
    it("fails when the CSMS answers the valid token's Authorize Invalid", async () => {
      expect((await run(c, [], "Invalid")).outcome).toBe("FAIL");
    }, 40_000);
  },
);

// The always-on response check judges the CALLRESULT itself: an answer that
// breaks the response schema fails the run although it is a CALLRESULT.
const BAD_ANSWERS: ReadonlyArray<{
  readonly id: string;
  readonly answerWith: Readonly<Record<string, unknown>>;
  readonly why: string;
}> = [
  {
    id: "cert201-lock-failure-event",
    answerWith: { NotifyEvent: { accepted: true } },
    why: "a NotifyEventResponse that is not empty (N07.FR.03, G05.FR.03)",
  },
  {
    id: "cert201-external-limit-set",
    answerWith: { NotifyChargingLimit: { status: "Accepted" } },
    why: "a NotifyChargingLimitResponse with a field the schema does not have",
  },
  {
    id: "cert201-transaction-start-ev-detected",
    answerWith: { TransactionEvent: { totalCost: "free" } },
    why: "a TransactionEventResponse whose totalCost is not a number",
  },
  {
    id: "cert16-time-notation",
    answerWith: { Heartbeat: { currentTime: "yesterday at noon" } },
    why: "a Heartbeat.conf whose currentTime is not an ISO 8601 date-time (1.6 section 3.15)",
  },
];

describe.each(BAD_ANSWERS)("$id", (b) => {
  it(`fails for ${b.why}`, async () => {
    const c = CASES.find((x) => x.id === b.id);
    if (!c) throw new Error(`no case for ${b.id}`);
    const got = await run(c, [], undefined, b.answerWith);
    expect(got.outcome).toBe("FAIL");
    expect(got.failed).toEqual(["csms-response-schema"]);
  }, 40_000);
});
