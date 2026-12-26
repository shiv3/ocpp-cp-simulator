// End-to-end test of `ocpp-cp-sim trace replay` (#1618): the real CLI records
// a short session against a scripted CSMS (--trace-output), then replays it,
// as a subprocess, against a fresh CSMS (reproduced), a CSMS that answers one
// call differently (diverged, names the call) and a CSMS that never speaks
// where the recording had it speak (a missing CALL).
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  startScriptedCsms,
  type ScriptedCsms,
  type ScriptedCsmsOptions,
} from "../traceReplay/__tests__/scriptedCsms";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const main = join(repoRoot, "apps/cli/src/main.ts");
const dir = mkdtempSync(join(tmpdir(), "trace-replay-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const servers: ScriptedCsms[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
});
const csmsWith = (options: ScriptedCsmsOptions): ScriptedCsms => {
  const s = startScriptedCsms(options);
  servers.push(s);
  return s;
};

type Command = readonly [string, Record<string, unknown>?];

/** Runs the simulator as a station, feeding it commands, and records its trace. */
async function recordSession(
  csms: ScriptedCsms,
  ocppVersion: "OCPP-1.6J" | "OCPP-2.0.1",
  commands: readonly Command[],
  traceFile: string,
): Promise<void> {
  const proc = Bun.spawn(
    [
      process.execPath,
      main,
      "--json",
      "--ws-url",
      csms.url,
      "--cp-id",
      "REPLAYCP",
      "--connectors",
      "1",
      "--ocpp-version",
      ocppVersion,
      "--trace-output",
      traceFile,
    ],
    { cwd: repoRoot, stdin: "pipe", stdout: "pipe", stderr: "ignore" },
  );
  const lines: string[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    const reader = proc.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        lines.push(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
  })();
  const answered = async (id: string): Promise<string> => {
    for (let waited = 0; waited < 15_000; waited += 20) {
      const hit = lines.find((l) => l.startsWith(`{"id":"${id}"`));
      if (hit !== undefined) return hit;
      await Bun.sleep(20);
    }
    throw new Error(`no answer to ${id}; saw:\n${lines.join("\n")}`);
  };
  let i = 0;
  for (const [command, params] of commands) {
    const id = `t${i++}`;
    proc.stdin.write(
      `${JSON.stringify({ id, command, ...(params ? { params } : {}) })}\n`,
    );
    await proc.stdin.flush();
    expect(await answered(id)).toContain('"ok":true');
    await Bun.sleep(150); // the CSMS's answer and the follow-up frames
  }
  await proc.stdin.end();
  expect(await proc.exited).toBe(0);
}

interface ReplayRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function replay(args: readonly string[]): Promise<ReplayRun> {
  const proc = Bun.spawn([process.execPath, main, "trace", "replay", ...args], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

const records = (file: string): Array<Record<string, unknown>> =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

const calls = (file: string, direction = "cp-to-csms"): string[] =>
  records(file)
    .filter((r) => r.messageType === "CALL" && r.direction === direction)
    .map((r) => String(r.action));

const v16: readonly Command[] = [
  ["connect"],
  ["ev_plug_in", { connector: 1 }],
  ["authorize", { tagId: "TAG1" }],
  ["start_transaction", { connector: 1, tagId: "TAG1" }],
  ["set_meter_value", { connector: 1, value: 500 }],
  ["send_meter_value", { connector: 1 }],
  ["set_meter_value", { connector: 1, value: 1500 }],
  ["send_meter_value", { connector: 1 }],
  ["stop_transaction", { connector: 1 }],
];

describe("trace replay, OCPP 1.6", () => {
  const recorded = join(dir, "rec16.jsonl");
  const recordingCsms = {
    subprotocol: "ocpp1.6",
    transactionId: 7,
    after: { StartTransaction: [{ action: "GetConfiguration", payload: {} }] },
  } as const;

  // Every test of the block reads the recording: made once, whichever tests run.
  beforeAll(async () => {
    const csms = startScriptedCsms(recordingCsms);
    try {
      await recordSession(csms, "OCPP-1.6J", v16, recorded);
    } finally {
      await csms.stop();
    }
  }, 60_000);

  test("records a session, then reproduces it against a fresh CSMS", async () => {
    expect(calls(recorded)).toContain("StartTransaction");
    expect(calls(recorded, "csms-to-cp")).toEqual(["GetConfiguration"]);

    // A different transaction id: the replay must carry the live one.
    const fresh = csmsWith({ ...recordingCsms, transactionId: 9001 });
    const replayed = join(dir, "replay16.jsonl");
    const r = await replay([
      recorded,
      "--csms",
      fresh.url,
      "--speed",
      "50",
      "--json",
      "--trace-output",
      replayed,
    ]);
    expect(r.stderr).toBe("");
    const verdict = JSON.parse(r.stdout) as {
      reproduced: boolean;
      summary: Record<string, number>;
    };
    expect(verdict.reproduced).toBe(true);
    expect(verdict.summary.different).toBe(0);
    expect(verdict.summary.csmsMatched).toBe(1);
    expect(r.code).toBe(0);

    // The CSMS saw the same CALLs, in the same order, on the identity path.
    expect(fresh.paths).toEqual(["/ocpp/REPLAYCP"]);
    expect(fresh.calls().map((c) => c.action)).toEqual(calls(recorded));
    // Fresh message ids, the live transactionId, shifted timestamps.
    const recordedIds = new Set(records(recorded).map((x) => x.messageId));
    for (const c of fresh.calls()) expect(recordedIds.has(c.id)).toBe(false);
    const meter = fresh.calls().filter((c) => c.action === "MeterValues");
    expect(meter.length).toBe(2);
    for (const m of [
      ...meter,
      ...fresh.calls().filter((c) => c.action === "StopTransaction"),
    ])
      expect(m.payload.transactionId).toBe(9001);
    const start = fresh.calls().find((c) => c.action === "StartTransaction")!;
    const recStart = records(recorded).find(
      (x) => x.messageType === "CALL" && x.action === "StartTransaction",
    )!;
    expect(Date.parse(String(start.payload.timestamp))).toBeGreaterThan(
      Date.parse(String((recStart.payload as { timestamp: string }).timestamp)),
    );
    // The station answered the CSMS's CALL with the recorded reply.
    expect(
      records(replayed).some(
        (x) =>
          x.direction === "cp-to-csms" &&
          x.messageType === "CALLRESULT" &&
          x.action === "GetConfiguration",
      ),
    ).toBe(true);
    // The replay's own trace holds the same CALLs.
    expect(calls(replayed)).toEqual(calls(recorded));
  });

  test("--keep-timestamps and --raw send what was recorded", async () => {
    const csms = csmsWith({ ...recordingCsms, transactionId: 9001 });
    const r = await replay([
      recorded,
      "--csms",
      csms.url,
      "--no-wait",
      "--raw",
      "--json",
    ]);
    // raw keeps the recorded transactionId (7): the CSMS answers the same
    // statuses, so the verdict is still "reproduced".
    expect(JSON.parse(r.stdout).reproduced).toBe(true);
    const stop = csms.calls().find((c) => c.action === "StopTransaction")!;
    expect(stop.payload.transactionId).toBe(7);
    const recorded0 = records(recorded).find(
      (x) => x.messageType === "CALL" && x.action === "StartTransaction",
    )!;
    expect(csms.calls().find((c) => c.action === "StartTransaction")!.id).toBe(
      String(recorded0.messageId),
    );
    const kept = csmsWith({ ...recordingCsms, transactionId: 9001 });
    await replay([
      recorded,
      "--csms",
      kept.url,
      "--no-wait",
      "--keep-timestamps",
      "--json",
    ]);
    expect(
      kept.calls().find((c) => c.action === "StartTransaction")!.payload
        .timestamp,
    ).toBe((recorded0.payload as { timestamp: string }).timestamp);
  });

  test("names the call a different CSMS answers differently", async () => {
    const other = csmsWith({
      ...recordingCsms,
      answers: { Authorize: () => ({ idTagInfo: { status: "Blocked" } }) },
    });
    const r = await replay([recorded, "--csms", other.url, "--no-wait"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("DIVERGED");
    expect(r.stdout).toMatch(
      /CALL #\d+ Authorize .*idTagInfo\.status recorded "Accepted", live "Blocked"/,
    );
    const asJson = await replay([
      recorded,
      "--csms",
      other.url,
      "--no-wait",
      "--json",
    ]);
    const verdict = JSON.parse(asJson.stdout) as {
      calls: Array<{ action: string; outcome: string }>;
    };
    const different = verdict.calls.filter((c) => c.outcome === "different");
    expect(different.length).toBeGreaterThan(0);
    expect(new Set(different.map((c) => c.action))).toEqual(
      new Set(["Authorize"]),
    );
    expect(asJson.code).toBe(1);
  });

  test("a CSMS that does not send the recorded CALL diverges; an extra CALL is answered NotImplemented", async () => {
    const quiet = csmsWith({ subprotocol: "ocpp1.6", transactionId: 7 });
    const missing = await replay([
      recorded,
      "--csms",
      quiet.url,
      "--no-wait",
      "--settle",
      "300",
      "--csms-call-timeout",
      "300",
    ]);
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain("never sent by the CSMS");
    expect(missing.stdout).toContain("GetConfiguration");

    const chatty = csmsWith({
      ...recordingCsms,
      after: {
        StartTransaction: [
          { action: "GetConfiguration", payload: {} },
          { action: "ClearCache", payload: {} },
        ],
      },
    });
    const extra = await replay([
      recorded,
      "--csms",
      chatty.url,
      "--no-wait",
      "--json",
    ]);
    expect(extra.code).toBe(1);
    expect(JSON.parse(extra.stdout).summary.csmsExtra).toBe(1);
  });

  test("Basic Auth: refused without it, accepted with it, the password is never printed or traced", async () => {
    const secret = "s3cret-pass-w0rd";
    const guarded = csmsWith({
      ...recordingCsms,
      transactionId: 9001,
      basicAuth: { user: "REPLAYCP", pass: secret },
    });
    const refused = await replay([
      recorded,
      "--csms",
      guarded.url,
      "--no-wait",
      "--connect-timeout",
      "3000",
    ]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("cannot connect");

    const replayed = join(dir, "replay-auth.jsonl");
    const ok = await replay([
      recorded,
      "--csms",
      guarded.url,
      "--basic-auth-pass",
      secret,
      "--no-wait",
      "--trace-output",
      replayed,
    ]);
    expect(ok.stdout).toContain("REPRODUCED");
    expect(ok.code).toBe(0);
    const wrong = await replay([
      recorded,
      "--csms",
      guarded.url.replace("ws://", "ws://REPLAYCP:wrong-pw-1@"),
      "--basic-auth-pass",
      "wrong-pw-2",
      "--no-wait",
      "--connect-timeout",
      "3000",
    ]);
    expect(wrong.code).toBe(2);
    for (const text of [
      ok.stdout,
      ok.stderr,
      refused.stderr,
      wrong.stdout,
      wrong.stderr,
      readFileSync(replayed, "utf8"),
    ]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain("wrong-pw");
    }
  });

  test("a record without a messageType (a frame that was not OCPP-J) is left out with a warning", async () => {
    const odd = join(dir, "odd.jsonl");
    const oddLine = JSON.stringify({
      schemaVersion: "1.1",
      direction: "cp-to-csms",
      chargePointId: "REPLAYCP",
      raw: "not an array",
      meta: { malformed: "not JSON" },
    });
    writeFileSync(odd, `${oddLine}\n${readFileSync(recorded, "utf8")}`);
    const csms = csmsWith({ ...recordingCsms, transactionId: 9001 });
    const r = await replay([odd, "--csms", csms.url, "--no-wait"]);
    expect(r.stderr).toContain("1 record(s) without a messageType");
    expect(r.stdout).toContain("REPRODUCED");
    expect(r.code).toBe(0);
  });

  test("--trace-output that is the input file is refused before anything is touched", async () => {
    const copy = join(dir, "own16.jsonl");
    writeFileSync(copy, readFileSync(recorded));
    const link = join(dir, "own16.symlink.jsonl");
    const hard = join(dir, "own16.hardlink.jsonl");
    symlinkSync(copy, link);
    linkSync(copy, hard);
    const before = readFileSync(copy, "utf8");
    // The CSMS address is unreachable on purpose: the check comes first.
    for (const out of [copy, link, hard]) {
      const r = await replay([
        copy,
        "--csms",
        "ws://127.0.0.1:1",
        "--trace-output",
        out,
      ]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("same file");
      expect(readFileSync(copy, "utf8")).toBe(before);
      expect(statSync(copy).size).toBeGreaterThan(0);
    }
    // The other way round: the input reached through the alias.
    const r = await replay([
      link,
      "--csms",
      "ws://127.0.0.1:1",
      "--trace-output",
      copy,
    ]);
    expect(r.code).toBe(2);
    expect(readFileSync(copy, "utf8")).toBe(before);
  });

  test("a CALLERROR in either direction is reproduced, and a different answer is a divergence", async () => {
    const withErrors = {
      subprotocol: "ocpp1.6",
      callErrors: {
        Authorize: {
          code: "NotSupported",
          description: "no authorization here",
          details: { why: "test" },
        },
      },
      after: { Authorize: [{ action: "NoSuchAction", payload: {} }] },
    } as const;
    const file = join(dir, "rec16-error.jsonl");
    const original = csmsWith(withErrors);
    await recordSession(
      original,
      "OCPP-1.6J",
      [["connect"], ["authorize", { tagId: "TAG1" }]],
      file,
    );
    const errors = records(file).filter((x) => x.messageType === "CALLERROR");
    // One from the CSMS to the station CALL, one from the station to the CSMS CALL.
    expect(errors.map((x) => x.direction).sort()).toEqual([
      "cp-to-csms",
      "csms-to-cp",
    ]);

    const same = await replay([
      file,
      "--csms",
      csmsWith(withErrors).url,
      "--no-wait",
      "--json",
    ]);
    expect(same.code).toBe(0);
    const verdict = JSON.parse(same.stdout) as {
      summary: Record<string, number>;
    };
    expect(verdict.summary.different).toBe(0);
    expect(verdict.summary.csmsMatched).toBe(1);

    // The station answered the live CSMS CALL with the recorded CALLERROR.
    const out = join(dir, "replay16-error.jsonl");
    await replay([
      file,
      "--csms",
      csmsWith(withErrors).url,
      "--no-wait",
      "--trace-output",
      out,
    ]);
    const answered = records(out).find(
      (x) => x.messageType === "CALLERROR" && x.direction === "cp-to-csms",
    ) as { error: { code: string } };
    const recordedAnswer = errors.find((x) => x.direction === "cp-to-csms") as {
      error: { code: string };
    };
    expect(answered.error.code).toBe(recordedAnswer.error.code);

    const accepting = await replay([
      file,
      "--csms",
      csmsWith({ subprotocol: "ocpp1.6" }).url,
      "--no-wait",
    ]);
    expect(accepting.code).toBe(1);
    expect(accepting.stdout).toContain("Authorize");
  });

  test("exit 2: bad input, several stations, an unreachable CSMS", async () => {
    expect(
      (
        await replay([
          join(dir, "missing.jsonl"),
          "--csms",
          "ws://127.0.0.1:1/x",
        ])
      ).code,
    ).toBe(2);
    expect((await replay([recorded])).code).toBe(2);
    const down = await replay([
      recorded,
      "--csms",
      "ws://127.0.0.1:1/ocpp",
      "--connect-timeout",
      "2000",
    ]);
    expect(down.code).toBe(2);
    expect(down.stderr).toContain("cannot connect");
  });
});

const v201: readonly Command[] = [
  ["connect"],
  ["ev_plug_in", { connector: 1 }],
  ["authorize", { tagId: "TAG201" }],
  ["start_transaction", { connector: 1, tagId: "TAG201" }],
  ["set_meter_value", { connector: 1, value: 800 }],
  [
    "transaction_event",
    { connector: 1, triggerReason: "MeterValuePeriodic", meterValues: true },
  ],
  ["stop_transaction", { connector: 1 }],
];

describe("trace replay, OCPP 2.0.1", () => {
  test("reproduces a recorded session and names a divergence", async () => {
    const recorded = join(dir, "rec201.jsonl");
    await recordSession(
      csmsWith({ subprotocol: "ocpp2.0.1" }),
      "OCPP-2.0.1",
      v201,
      recorded,
    );
    expect(calls(recorded)).toContain("TransactionEvent");

    const fresh = csmsWith({ subprotocol: "ocpp2.0.1" });
    const ok = await replay([
      recorded,
      "--csms",
      fresh.url,
      "--no-wait",
      "--json",
    ]);
    expect(JSON.parse(ok.stdout).reproduced).toBe(true);
    expect(ok.code).toBe(0);
    expect(fresh.calls().map((c) => c.action)).toEqual(calls(recorded));

    const other = csmsWith({
      subprotocol: "ocpp2.0.1",
      answers: { Authorize: () => ({ idTokenInfo: { status: "Invalid" } }) },
    });
    const bad = await replay([recorded, "--csms", other.url, "--no-wait"]);
    expect(bad.code).toBe(1);
    expect(bad.stdout).toMatch(
      /Authorize .*idTokenInfo\.status recorded "Accepted", live "Invalid"/,
    );
  });
});
