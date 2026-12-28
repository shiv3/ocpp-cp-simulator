/**
 * ocpp.ts -- OCPP-J wire-frame parser + uniqueId correlation.
 *
 * The simulator CLI (apps/cli/src/main.ts --json) does not emit a structured
 * event carrying raw OCPP frames: ChargePointEvents declares `messageSent`
 * / `messageReceived` payloads shaped exactly for this, but nothing in the
 * codebase ever emits them (see the Task 1 investigation notes in
 * .superpowers/sdd/tsr-task-1-report.md). What IS always present, JSON
 * mode or not, is the plain-text line the shared Logger writes straight to
 * console for every WebSocket frame:
 *
 *   [<iso-timestamp>] [<LEVEL>] [WebSocket] Sent: [2,"<uniqueId>","<Action>",{...}]
 *   [<iso-timestamp>] [<LEVEL>] [WebSocket] Received: [3,"<uniqueId>",{...}]
 *
 * This module parses that line format into typed frames and correlates a
 * request to its response by OCPP-J `uniqueId` -- not by "next matching
 * line within N lines of the request" (the bash predecessor's
 * check_response_status / check_sent_result window-scan), which can pick
 * up the wrong CALLRESULT when other traffic (StatusNotification, a second
 * concurrent op, ...) is interleaved on the wire between a request and its
 * own response.
 */

export type Direction = "sent" | "received";

export interface CallFrame {
  kind: "call";
  direction: Direction;
  uniqueId: string;
  action: string;
  payload: unknown;
  timestamp: string;
  /**
   * Epoch ms of the capture for assertions on timing, set when the charge
   * point runs on a clock of its own: station time on a virtual clock, wall
   * time on a scaled one, where the CSMS answers in wall time while the log
   * timestamp is station time. Absent otherwise (schema 1.14).
   */
  at?: number;
  raw: string;
}

export interface CallResultFrame {
  kind: "callresult";
  direction: Direction;
  uniqueId: string;
  payload: unknown;
  timestamp: string;
  /**
   * Epoch ms of the capture for assertions on timing, set when the charge
   * point runs on a clock of its own: station time on a virtual clock, wall
   * time on a scaled one, where the CSMS answers in wall time while the log
   * timestamp is station time. Absent otherwise (schema 1.14).
   */
  at?: number;
  raw: string;
}

export interface CallErrorFrame {
  kind: "callerror";
  direction: Direction;
  uniqueId: string;
  errorCode: string;
  errorDescription: string;
  errorDetails: unknown;
  timestamp: string;
  /**
   * Epoch ms of the capture for assertions on timing, set when the charge
   * point runs on a clock of its own: station time on a virtual clock, wall
   * time on a scaled one, where the CSMS answers in wall time while the log
   * timestamp is station time. Absent otherwise (schema 1.14).
   */
  at?: number;
  raw: string;
}

export type ResponseFrame = CallResultFrame | CallErrorFrame;
export type Frame = CallFrame | CallResultFrame | CallErrorFrame;

// `[<timestamp>] [<LEVEL>] [<Type>] <rest>` -- the Logger's plain-format
// line (packages/core/src/cp/shared/Logger.ts formatLogEntry). Only WebSocket-typed lines
// ever carry "Sent:"/"Received:", but matching on the prefix generally
// keeps this parser agnostic to which LogType wrote it.
// A console line of a station on a simulated clock has ` sim` after its time.
const LOG_LINE_RE = /^\[([^\]]+?)(?: sim)?\]\s+\[[^\]]+\]\s+\[[^\]]+\]\s+(.*)$/;
const FRAME_MESSAGE_RE = /^(Sent|Received):\s+(\[.*\])\s*$/;

/**
 * Parses just the `Sent:/Received: [...]` frame message half (no log-line
 * prefix) into a {@link Frame}. `raw` is what ends up in the returned
 * frame's `raw` field -- callers that only have the bare message (e.g.
 * {@link TranscriptBuffer}, which subscribes to structured {@link LogEntry}s
 * rather than formatted lines) can pass it explicitly; it defaults to
 * `message` itself. {@link parseLogLine} passes the full formatted line so
 * its frames' `raw` stays the whole line, matching prior behavior.
 */
export function parseFrameMessage(
  message: string,
  timestamp: string,
  raw: string = message,
): Frame | null {
  const frameMatch = FRAME_MESSAGE_RE.exec(message);
  if (!frameMatch) return null;
  const direction: Direction = frameMatch[1] === "Sent" ? "sent" : "received";

  let parsed: unknown;
  try {
    parsed = JSON.parse(frameMatch[2]);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || typeof parsed[0] !== "number") return null;

  const messageTypeId = parsed[0];
  const uniqueId = String(parsed[1] ?? "");
  if (!uniqueId) return null;

  switch (messageTypeId) {
    case 2: {
      if (parsed.length < 4 || typeof parsed[2] !== "string") return null;
      return {
        kind: "call",
        direction,
        uniqueId,
        action: parsed[2],
        payload: parsed[3],
        timestamp,
        raw,
      };
    }
    case 3: {
      if (parsed.length < 3) return null;
      return {
        kind: "callresult",
        direction,
        uniqueId,
        payload: parsed[2],
        timestamp,
        raw,
      };
    }
    case 4: {
      if (parsed.length < 5 || typeof parsed[2] !== "string") return null;
      return {
        kind: "callerror",
        direction,
        uniqueId,
        errorCode: parsed[2],
        errorDescription: String(parsed[3] ?? ""),
        errorDetails: parsed[4],
        timestamp,
        raw,
      };
    }
    default:
      return null;
  }
}

/**
 * Parses a single stdout line from the simulator CLI into a {@link Frame},
 * or returns null for anything that isn't an OCPP-J Sent/Received line
 * (structured JSON events, JSON command responses, other log lines, blank
 * lines).
 */
export function parseLogLine(line: string): Frame | null {
  const lineMatch = LOG_LINE_RE.exec(line);
  if (!lineMatch) return null;
  const [, timestamp, rest] = lineMatch;
  return parseFrameMessage(rest, timestamp, line);
}

/** Parses a whole multi-line log (or stdout capture), preserving order. */
export function parseLog(text: string): Frame[] {
  const frames: Frame[] = [];
  for (const line of text.split("\n")) {
    const frame = parseLogLine(line);
    if (frame) frames.push(frame);
  }
  return frames;
}

/**
 * Finds the `occurrence`-th (0-indexed, default 0) CALL frame matching
 * `direction` + `action`, in log order.
 */
export function findCall(
  frames: readonly Frame[],
  direction: Direction,
  action: string,
  occurrence = 0,
): CallFrame | undefined {
  let seen = 0;
  for (const frame of frames) {
    if (
      frame.kind === "call" &&
      frame.direction === direction &&
      frame.action === action
    ) {
      if (seen === occurrence) return frame;
      seen++;
    }
  }
  return undefined;
}

/** Returns every CALL frame matching `direction` + `action`, in log order. */
export function findAllCalls(
  frames: readonly Frame[],
  direction: Direction,
  action: string,
): CallFrame[] {
  return frames.filter(
    (f): f is CallFrame =>
      f.kind === "call" && f.direction === direction && f.action === action,
  );
}

/**
 * Finds the CALLRESULT/CALLERROR that answers `call`, correlated strictly
 * by OCPP-J `uniqueId` and reply direction (a response to a sent CALL must
 * be received, and vice versa) -- never by adjacency in the log. Returns
 * the FIRST such response in log order (an OCPP peer should never send two
 * responses to the same uniqueId, but this is deterministic either way).
 *
 * uniqueId-uniqueness assumption: this correlation is only sound if
 * `uniqueId`s are effectively unique for the span of the log being
 * searched. In practice they are -- both the CP (OCPPWebSocket) and SteVe
 * generate UUIDs per outstanding request -- but a long-running or reused
 * log CAN contain the same uniqueId string twice by coincidence (or, in a
 * test fixture, deliberately). Guard against that: a response can only
 * ever be for the CALL that precedes it on the wire, so this only searches
 * frames STRICTLY AFTER `call`'s own position in `frames` -- an earlier
 * frame sharing the same uniqueId (e.g. a stale response left over from a
 * prior exchange that happened to reuse the id) is never matched, even
 * though it satisfies direction+uniqueId.
 */
export function findResponseFor(
  frames: readonly Frame[],
  call: CallFrame,
): ResponseFrame | undefined {
  const responseDirection: Direction =
    call.direction === "sent" ? "received" : "sent";
  const callIndex = frames.indexOf(call);
  const start = callIndex === -1 ? 0 : callIndex + 1;
  for (let i = start; i < frames.length; i++) {
    const frame = frames[i];
    if (
      (frame.kind === "callresult" || frame.kind === "callerror") &&
      frame.direction === responseDirection &&
      frame.uniqueId === call.uniqueId
    ) {
      return frame;
    }
  }
  return undefined;
}

/**
 * The ids of the transactions a transcript shows the charge point starting, in
 * order: OCPP 1.6 takes the `transactionId` the CSMS answered a
 * StartTransaction with; 2.x takes the `transactionInfo.transactionId` the
 * charge point put in a `TransactionEvent` of type `Started`. A start the CSMS
 * has not answered yet (1.6) is not listed.
 */
export function transactionIdsOf(
  frames: readonly Frame[],
): Array<number | string> {
  const ids: Array<number | string> = [];
  const add = (id: unknown): void => {
    if (
      (typeof id === "number" || (typeof id === "string" && id.length > 0)) &&
      !ids.includes(id)
    ) {
      ids.push(id);
    }
  };
  for (const call of findAllCalls(frames, "sent", "StartTransaction")) {
    const response = findResponseFor(frames, call);
    if (response?.kind === "callresult") {
      add(
        (response.payload as { transactionId?: unknown } | null)?.transactionId,
      );
    }
  }
  for (const call of findAllCalls(frames, "sent", "TransactionEvent")) {
    const payload = call.payload as {
      eventType?: unknown;
      transactionInfo?: { transactionId?: unknown };
    } | null;
    if (payload?.eventType === "Started") {
      add(payload.transactionInfo?.transactionId);
    }
  }
  return ids;
}
