/**
 * Turns the records of a trace into a {@link ReplayPlan}: selects one
 * station, pairs every CALL with the reply that was recorded for it, and
 * works out which earlier replies a CALL waited for in the recording.
 */
import type {
  PlanResult,
  PlannedCall,
  RecordedCsmsCall,
  RecordedReply,
  ReplayRecord,
} from "./types";

/** The charge point ids in a trace, in order of first appearance. */
export function stationIds(records: readonly ReplayRecord[]): string[] {
  const ids: string[] = [];
  for (const r of records) {
    const id = r.chargePointId ?? "";
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

const time = (r: ReplayRecord): number | undefined => {
  if (r.timestamp === undefined) return undefined;
  const ms = Date.parse(r.timestamp);
  return Number.isNaN(ms) ? undefined : ms;
};

function toReply(r: ReplayRecord): RecordedReply {
  return {
    kind: r.messageType === "CALLERROR" ? "CALLERROR" : "CALLRESULT",
    payload: r.payload,
    ...(r.errorCode !== undefined ? { errorCode: r.errorCode } : {}),
    ...(r.errorDescription !== undefined
      ? { errorDescription: r.errorDescription }
      : {}),
    ...(r.errorDetails !== undefined ? { errorDetails: r.errorDetails } : {}),
    ...(r.raw !== undefined ? { raw: r.raw } : {}),
    ...(time(r) !== undefined ? { timestampMs: time(r) } : {}),
  };
}

/**
 * Plans the replay of one station. `cpId` may be left out when the trace has
 * exactly one station; otherwise the error lists the ids to choose from.
 */
export function planReplay(
  all: readonly ReplayRecord[],
  cpId?: string,
): PlanResult {
  const ids = stationIds(all);
  if (ids.length === 0) return { ok: false, message: "the trace is empty" };
  let chosen: string;
  if (cpId !== undefined) {
    if (!ids.includes(cpId))
      return {
        ok: false,
        message: `no station "${cpId}" in the trace; it has: ${ids.map((i) => `"${i}"`).join(", ")}`,
      };
    chosen = cpId;
  } else if (ids.length === 1) {
    chosen = ids[0];
  } else {
    return {
      ok: false,
      message: `the trace holds ${ids.length} stations; choose one with --cp-id: ${ids.map((i) => `"${i}"`).join(", ")}`,
    };
  }
  const records = all.filter((r) => (r.chargePointId ?? "") === chosen);
  const versions = new Set(
    records.flatMap((r) => (r.ocppVersion ? [r.ocppVersion] : [])),
  );
  if (versions.size > 1)
    return {
      ok: false,
      message: `station "${chosen}" has records of several OCPP versions (${[...versions].join(", ")})`,
    };

  // The reply recorded for each CALL, found by message id and direction.
  const cpReplyAt = new Map<string, number>(); // replies of the CSMS to station CALLs
  const csmsReplyAt = new Map<string, number>(); // replies of the station to CSMS CALLs
  records.forEach((r, i) => {
    if (r.messageId === undefined) return;
    if (r.messageType === "CALLRESULT" || r.messageType === "CALLERROR") {
      const map = r.direction === "csms-to-cp" ? cpReplyAt : csmsReplyAt;
      if (!map.has(r.messageId)) map.set(r.messageId, i);
    }
  });

  const calls: PlannedCall[] = [];
  const csmsCalls: RecordedCsmsCall[] = [];
  const replyIndexOfCall: number[] = []; // record index of each station CALL's reply, -1 if none
  records.forEach((r, i) => {
    if (r.messageType !== "CALL" || r.action === undefined) return;
    if (r.messageId === undefined) return;
    if (r.direction === "cp-to-csms") {
      const replyAt = cpReplyAt.get(r.messageId);
      const prevCall = calls.length > 0 ? calls[calls.length - 1] : undefined;
      const from = prevCall ? prevCall.recordIndex : -1;
      const awaits: number[] = [];
      replyIndexOfCall.forEach((at, m) => {
        if (at > from && at < i) awaits.push(m);
      });
      const before = i > 0 ? time(records[i - 1]) : undefined;
      const own = time(r);
      calls.push({
        index: calls.length,
        recordIndex: i,
        messageId: r.messageId,
        action: r.action,
        payload: r.payload,
        ...(r.raw !== undefined ? { raw: r.raw } : {}),
        ...(own !== undefined ? { timestampMs: own } : {}),
        gapMs:
          before !== undefined && own !== undefined
            ? Math.max(0, own - before)
            : 0,
        awaits,
        ...(replyAt !== undefined
          ? { recordedReply: toReply(records[replyAt]) }
          : {}),
      });
      replyIndexOfCall.push(replyAt ?? -1);
    } else {
      const replyAt = csmsReplyAt.get(r.messageId);
      csmsCalls.push({
        index: csmsCalls.length,
        messageId: r.messageId,
        action: r.action,
        payload: r.payload,
        ...(replyAt !== undefined ? { reply: toReply(records[replyAt]) } : {}),
      });
    }
  });
  if (calls.length === 0)
    return {
      ok: false,
      message: `station "${chosen}" has no cp-to-csms CALL to replay`,
    };
  return {
    ok: true,
    plan: {
      chargePointId: chosen,
      ocppVersion: [...versions][0] ?? "1.6",
      calls,
      csmsCalls,
    },
  };
}

/** The WebSocket subprotocol of an OCPP version, or undefined when unsupported. */
export function subprotocolFor(ocppVersion: string): string | undefined {
  return ocppVersion === "1.6" ||
    ocppVersion === "2.0.1" ||
    ocppVersion === "2.1"
    ? `ocpp${ocppVersion}`
    : undefined;
}
