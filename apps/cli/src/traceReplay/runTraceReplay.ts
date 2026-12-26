/**
 * `ocpp-cp-sim trace replay` (#1618): reads a trace, plans the replay of one
 * station and plays it against a live CSMS over a WebSocket. The logic is in
 * packages/trace/src/replay; this file is the socket, the clock and the
 * printing. Exit 0 = reproduced, 1 = diverged, 2 = bad input or a connection
 * that could not be made or was lost.
 */
import { readFileSync } from "node:fs";
import { openOcppWebSocket } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import { readTraceText } from "@ocpp-cp-simulator/trace/invariants/readTraceText";
import {
  planReplay,
  subprotocolFor,
} from "@ocpp-cp-simulator/trace/replay/plan";
import {
  runReplay,
  type ReplayClock,
  type ReplayTransport,
} from "@ocpp-cp-simulator/trace/replay/player";
import { formatVerdict } from "@ocpp-cp-simulator/trace/replay/verdict";
import type { ReplayRecord } from "@ocpp-cp-simulator/trace/replay/types";
import { isSameFile, openReplayTraceWriter } from "./traceOut";
import type { TraceReplayArgs } from "./parseTraceReplayArgs";

export interface TraceReplayIo {
  readonly readFile: (path: string) => string;
  readonly readStdin: () => string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Opens the connection; resolves once it is open. */
  readonly connect: (target: ConnectTarget) => Promise<ConnectedSocket>;
  readonly clock: ReplayClock;
}

export interface ConnectTarget {
  /** The CSMS endpoint, without the station identity. */
  readonly baseUrl: string;
  readonly identity: string;
  /** "1.6", "2.0.1" or "2.1". */
  readonly ocppVersion: string;
  readonly basicAuth: { username: string; password: string } | null;
  readonly timeoutMs: number;
}

export interface ConnectedSocket extends ReplayTransport {
  close(): void;
}

const wallClock: ReplayClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    }),
};

const CORE_VERSION: Record<string, string> = {
  "1.6": "OCPP-1.6J",
  "2.0.1": "OCPP-2.0.1",
  "2.1": "OCPP-2.1",
};

/**
 * A URL for messages: no user name, password or query (a token can ride in
 * either). The replay never prints what it was given for authentication.
 */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = "";
    u.password = "";
    u.search = u.search === "" ? "" : "?...";
    return u.toString();
  } catch {
    return "<invalid URL>";
  }
}

/** Opens the WebSocket the way the station does and waits for it to open. */
export function connectWebSocket(
  target: ConnectTarget,
): Promise<ConnectedSocket> {
  const subprotocol = `ocpp${target.ocppVersion}`;
  return new Promise((resolve, reject) => {
    let messageHandler: (text: string) => void = () => {};
    let closeHandler: (reason: string) => void = () => {};
    let opened = false;
    const ws = openOcppWebSocket({
      baseUrl: target.baseUrl,
      chargePointId: target.identity,
      basicAuth: target.basicAuth,
      ocppVersion: CORE_VERSION[target.ocppVersion],
      onopen: () => {
        opened = true;
        clearTimeout(timer);
        if (ws.protocol !== subprotocol) {
          ws.close();
          reject(
            new Error(
              `the CSMS selected the subprotocol "${ws.protocol}", not "${subprotocol}"`,
            ),
          );
          return;
        }
        resolve({
          send: (text) => ws.send(text),
          onMessage: (h) => {
            messageHandler = h;
          },
          onClose: (h) => {
            closeHandler = h;
          },
          close: () => ws.close(),
        });
      },
      onmessage: (e) => messageHandler(String(e.data)),
      onerror: () => {
        if (!opened) {
          clearTimeout(timer);
          reject(new Error("the WebSocket connection failed"));
        }
      },
      onclose: (e) => {
        if (!opened) {
          clearTimeout(timer);
          reject(
            new Error(`the connection closed (${e.code}) before it opened`),
          );
        } else closeHandler(String(e.code));
      },
    });
    const timer = setTimeout(() => {
      reject(new Error(`no connection within ${target.timeoutMs} ms`));
      ws.close();
    }, target.timeoutMs);
  });
}

const defaultIo: TraceReplayIo = {
  readFile: (path) => readFileSync(path, "utf8"),
  readStdin: () => readFileSync(0, "utf8"),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  connect: connectWebSocket,
  clock: wallClock,
};

export async function runTraceReplay(
  args: TraceReplayArgs,
  io: TraceReplayIo = defaultIo,
): Promise<number> {
  // The output is emptied when it opens: never when it is the recording itself.
  if (
    args.traceOutput !== undefined &&
    args.file !== "-" &&
    isSameFile(args.file, args.traceOutput)
  ) {
    io.stderr(
      `Error: --trace-output ${args.traceOutput} is the same file as the recording ${args.file}; choose another path\n`,
    );
    return 2;
  }
  let text: string;
  try {
    text = args.file === "-" ? io.readStdin() : io.readFile(args.file);
  } catch (err) {
    io.stderr(
      `Error: cannot read ${args.file}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }
  const parsed = readTraceText(text, { lenient: true });
  if (!parsed.ok) {
    io.stderr(`Error: ${args.file}: ${parsed.message}\n`);
    return 2;
  }
  if (parsed.skipped > 0)
    io.stderr(
      `Warning: ${parsed.skipped} record(s) without a messageType (frames that were not OCPP-J, meta.malformed) cannot be replayed and were left out\n`,
    );
  const planned = planReplay(parsed.records as ReplayRecord[], args.cpId);
  if (!planned.ok) {
    io.stderr(`Error: ${planned.message}\n`);
    return 2;
  }
  const { plan } = planned;
  const version = args.ocppVersion ?? plan.ocppVersion;
  const subprotocol = subprotocolFor(version);
  if (subprotocol === undefined) {
    io.stderr(
      `Error: no WebSocket subprotocol for OCPP ${version}; pass --ocpp-version 1.6, 2.0.1 or 2.1\n`,
    );
    return 2;
  }
  try {
    new URL(args.csms);
  } catch {
    io.stderr(`Error: --csms is not a valid URL\n`);
    return 2;
  }
  const identity = args.identity ?? plan.chargePointId;
  const shown = redactUrl(args.csms);
  let tap:
    | ((d: "cp-to-csms" | "csms-to-cp", t: string, at: number) => void)
    | undefined;
  if (args.traceOutput !== undefined) {
    try {
      const writer = await openReplayTraceWriter(
        args.traceOutput,
        args.identity ?? plan.chargePointId,
        version,
      );
      tap = (d, t, at) => writer.frame(d, t, at);
    } catch (err) {
      io.stderr(
        `Error: --trace-output ${args.traceOutput}: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 2;
    }
  }

  let socket: ConnectedSocket;
  try {
    socket = await io.connect({
      baseUrl: args.csms,
      identity,
      ocppVersion: version,
      basicAuth:
        args.basicAuthUser !== undefined || args.basicAuthPass !== undefined
          ? {
              username: args.basicAuthUser ?? identity,
              password: args.basicAuthPass ?? "",
            }
          : null,
      timeoutMs: args.connectTimeoutMs,
    });
  } catch (err) {
    io.stderr(
      `Error: cannot connect to ${shown}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }
  try {
    const result = await runReplay(plan, socket, io.clock, {
      speed: args.speed,
      ...(args.maxGapMs !== undefined ? { maxGapMs: args.maxGapMs } : {}),
      raw: args.raw,
      keepTimestamps: args.keepTimestamps,
      onUnexpectedCall: args.onUnexpectedCall,
      replyTimeoutMs: args.replyTimeoutMs,
      settleMs: args.settleMs,
      csmsCallTimeoutMs: args.csmsCallTimeoutMs,
      ...(tap ? { tap } : {}),
    });
    io.stdout(
      args.json
        ? `${JSON.stringify(result.verdict)}\n`
        : formatVerdict(result.verdict, args.maxShown),
    );
    if (result.transportError !== undefined) {
      io.stderr(`Error: the connection was lost (${result.transportError})\n`);
      return 2;
    }
    return result.verdict.reproduced ? 0 : 1;
  } finally {
    socket.close();
  }
}
