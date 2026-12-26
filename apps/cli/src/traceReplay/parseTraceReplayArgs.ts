/**
 * Argument parser for `ocpp-cp-sim trace replay` (#1618). A pure function, like
 * parseTraceCheckArgs, so the flag edge cases are unit tested without a spawn.
 */
export interface TraceReplayArgs {
  /** Trace file; "-" reads stdin. */
  readonly file: string;
  readonly csms: string;
  readonly cpId?: string;
  /** Identity in the URL path; defaults to the station's id in the trace. */
  readonly identity?: string;
  readonly ocppVersion?: "1.6" | "2.0.1" | "2.1";
  /** 0 = do not wait between CALLs. */
  readonly speed: number;
  readonly maxGapMs?: number;
  readonly keepTimestamps: boolean;
  readonly raw: boolean;
  readonly onUnexpectedCall: "not-implemented" | "fail";
  readonly replyTimeoutMs: number;
  readonly settleMs: number;
  /** How long a CALL waits for the CSMS CALL the recording had before it. */
  readonly csmsCallTimeoutMs: number;
  readonly basicAuthUser?: string;
  readonly basicAuthPass?: string;
  readonly connectTimeoutMs: number;
  readonly json: boolean;
  readonly maxShown: number;
  readonly traceOutput?: string;
}

export type TraceReplayParseResult =
  { ok: true; args: TraceReplayArgs } | { ok: false; message: string };

export const TRACE_REPLAY_USAGE =
  "Usage: ocpp-cp-sim trace replay <trace.jsonl | -> --csms <ws-url> [--cp-id <id>]\n" +
  "         [--identity <id>] [--ocpp-version 1.6|2.0.1|2.1]\n" +
  "         [--speed <factor> | --no-wait] [--max-gap <ms>]\n" +
  "         [--keep-timestamps] [--raw] [--on-unexpected-call not-implemented|fail]\n" +
  "         [--reply-timeout <ms>] [--csms-call-timeout <ms>] [--settle <ms>] [--connect-timeout <ms>]\n" +
  "         [--basic-auth-user <u>] [--basic-auth-pass <p>]\n" +
  "         [--json] [--max-shown <n>] [--trace-output <path>]";

const fail = (message: string): TraceReplayParseResult => ({
  ok: false,
  message: `Error: ${message}\n${TRACE_REPLAY_USAGE}`,
});

/** Parses the arguments after `trace replay`. */
export function parseTraceReplayArgs(
  argv: readonly string[],
): TraceReplayParseResult {
  let file: string | undefined;
  let csms: string | undefined;
  let cpId: string | undefined;
  let identity: string | undefined;
  let ocppVersion: TraceReplayArgs["ocppVersion"];
  let speed = 1;
  let maxGapMs: number | undefined;
  let keepTimestamps = false;
  let raw = false;
  let onUnexpectedCall: TraceReplayArgs["onUnexpectedCall"] = "not-implemented";
  let replyTimeoutMs = 30_000;
  let settleMs = 2_000;
  let csmsCallTimeoutMs = 10_000;
  let basicAuthUser: string | undefined;
  let basicAuthPass: string | undefined;
  let connectTimeoutMs = 10_000;
  let json = false;
  let maxShown = 20;
  let traceOutput: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string | undefined => {
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith("--") && v.length > 2))
        return undefined;
      i++;
      return v;
    };
    const number = (min: number): number | undefined => {
      const v = value();
      const n = v === undefined || v.trim() === "" ? NaN : Number(v);
      return Number.isFinite(n) && n >= min ? n : undefined;
    };
    if (arg === "--help" || arg === "-h") {
      return { ok: false, message: TRACE_REPLAY_USAGE };
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--keep-timestamps") {
      keepTimestamps = true;
    } else if (arg === "--raw") {
      raw = true;
    } else if (arg === "--no-wait") {
      speed = 0;
    } else if (arg === "--csms") {
      csms = value();
      if (!csms) return fail("--csms needs a ws:// or wss:// URL");
    } else if (arg === "--cp-id") {
      cpId = value();
      if (cpId === undefined) return fail("--cp-id needs a charge point id");
    } else if (arg === "--identity") {
      identity = value();
      if (!identity) return fail("--identity needs a charge point id");
    } else if (arg === "--trace-output") {
      traceOutput = value();
      if (!traceOutput) return fail("--trace-output needs a file path");
    } else if (arg === "--ocpp-version") {
      const v = value();
      if (v !== "1.6" && v !== "2.0.1" && v !== "2.1")
        return fail("--ocpp-version must be 1.6, 2.0.1 or 2.1");
      ocppVersion = v;
    } else if (arg === "--on-unexpected-call") {
      const v = value();
      if (v !== "not-implemented" && v !== "fail")
        return fail("--on-unexpected-call must be not-implemented or fail");
      onUnexpectedCall = v;
    } else if (arg === "--speed") {
      const n = number(0);
      if (n === undefined) return fail("--speed must be a number >= 0");
      speed = n;
    } else if (arg === "--max-gap") {
      maxGapMs = number(0);
      if (maxGapMs === undefined) return fail("--max-gap must be ms >= 0");
    } else if (arg === "--reply-timeout") {
      const n = number(1);
      if (n === undefined) return fail("--reply-timeout must be ms >= 1");
      replyTimeoutMs = n;
    } else if (arg === "--csms-call-timeout") {
      const n = number(0);
      if (n === undefined) return fail("--csms-call-timeout must be ms >= 0");
      csmsCallTimeoutMs = n;
    } else if (arg === "--basic-auth-user") {
      basicAuthUser = value();
      if (!basicAuthUser) return fail("--basic-auth-user needs a username");
    } else if (arg === "--basic-auth-pass") {
      basicAuthPass = value();
      if (basicAuthPass === undefined)
        return fail("--basic-auth-pass needs a password");
    } else if (arg === "--settle") {
      const n = number(0);
      if (n === undefined) return fail("--settle must be ms >= 0");
      settleMs = n;
    } else if (arg === "--connect-timeout") {
      const n = number(1);
      if (n === undefined) return fail("--connect-timeout must be ms >= 1");
      connectTimeoutMs = n;
    } else if (arg === "--max-shown") {
      const n = number(0);
      if (n === undefined || !Number.isInteger(n))
        return fail("--max-shown must be an integer >= 0");
      maxShown = n;
    } else if (arg.startsWith("--")) {
      return fail(`unknown option ${arg}`);
    } else if (file === undefined) {
      file = arg;
    } else {
      return fail(`unexpected argument ${arg}`);
    }
  }
  if (file === undefined)
    return fail("a trace file is required (or - for stdin)");
  if (csms === undefined) return fail("--csms <ws-url> is required");
  if (!/^wss?:\/\//i.test(csms))
    return fail("--csms must be a ws:// or wss:// URL");
  return {
    ok: true,
    args: {
      file,
      csms,
      ...(cpId !== undefined ? { cpId } : {}),
      ...(identity !== undefined ? { identity } : {}),
      ...(ocppVersion !== undefined ? { ocppVersion } : {}),
      speed,
      ...(maxGapMs !== undefined ? { maxGapMs } : {}),
      keepTimestamps,
      raw,
      onUnexpectedCall,
      replyTimeoutMs,
      settleMs,
      csmsCallTimeoutMs,
      ...(basicAuthUser !== undefined ? { basicAuthUser } : {}),
      ...(basicAuthPass !== undefined ? { basicAuthPass } : {}),
      connectTimeoutMs,
      json,
      maxShown,
      ...(traceOutput !== undefined ? { traceOutput } : {}),
    },
  };
}
