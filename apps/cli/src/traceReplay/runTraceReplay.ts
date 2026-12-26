/**
 * `ocpp-cp-sim trace replay` (#1618): reads a trace, plans the replay of one
 * station and plays it against a live CSMS over a WebSocket. The logic is in
 * packages/trace/src/replay; this file is the socket, the clock and the
 * printing. Exit 0 = reproduced, 1 = diverged, 2 = bad input or a connection
 * that could not be made or was lost.
 */
import { readFileSync } from "node:fs";
import { buildOcppWebSocketUrl } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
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
import { openReplayTraceWriter } from "./traceOut";
import type { TraceReplayArgs } from "./parseTraceReplayArgs";

export interface TraceReplayIo {
  readonly readFile: (path: string) => string;
  readonly readStdin: () => string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Opens the connection; resolves once it is open. */
  readonly connect: (
    url: string,
    subprotocol: string,
    timeoutMs: number,
  ) => Promise<ConnectedSocket>;
  readonly clock: ReplayClock;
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

/** Opens a WebSocket with the OCPP subprotocol and waits for it to open. */
export function connectWebSocket(
  url: string,
  subprotocol: string,
  timeoutMs: number,
): Promise<ConnectedSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, [subprotocol]);
    let messageHandler: (text: string) => void = () => {};
    let closeHandler: (reason: string) => void = () => {};
    let opened = false;
    const timer = setTimeout(() => {
      reject(new Error(`no connection within ${timeoutMs} ms`));
      ws.close();
    }, timeoutMs);
    ws.addEventListener("open", () => {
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
    });
    ws.addEventListener("message", (e) => messageHandler(String(e.data)));
    ws.addEventListener("error", () => {
      if (!opened) {
        clearTimeout(timer);
        reject(new Error("the WebSocket connection failed"));
      }
    });
    ws.addEventListener("close", (e) => {
      if (!opened) {
        clearTimeout(timer);
        reject(new Error(`the connection closed (${e.code}) before it opened`));
      } else closeHandler(String(e.code));
    });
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
  let text: string;
  try {
    text = args.file === "-" ? io.readStdin() : io.readFile(args.file);
  } catch (err) {
    io.stderr(
      `Error: cannot read ${args.file}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }
  const parsed = readTraceText(text);
  if (!parsed.ok) {
    io.stderr(`Error: ${args.file}: ${parsed.message}\n`);
    return 2;
  }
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
  let url: string;
  try {
    url = buildOcppWebSocketUrl({
      baseUrl: args.csms,
      chargePointId: args.identity ?? plan.chargePointId,
      basicAuth: null,
    });
  } catch {
    io.stderr(`Error: --csms is not a valid URL: ${args.csms}\n`);
    return 2;
  }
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
    socket = await io.connect(url, subprotocol, args.connectTimeoutMs);
  } catch (err) {
    io.stderr(
      `Error: cannot connect to ${url}: ${err instanceof Error ? err.message : String(err)}\n`,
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
