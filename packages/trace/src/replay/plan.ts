/**
 * Turns the records of a trace into a {@link ReplayPlan}: selects one
 * station, pairs every CALL with the reply that was recorded for it, and
 * works out which earlier replies a CALL waited for in the recording.
 */
import { pairReplies } from "./pairing";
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
    ...(r.error?.code !== undefined ? { errorCode: r.error.code } : {}),
    ...(r.error?.description !== undefined
      ? { errorDescription: r.error.description }
      : {}),
    ...(r.error?.details !== undefined
      ? { errorDetails: r.error.details }
      : {}),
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

  const replyAt = pairReplies(records);

  const calls: PlannedCall[] = [];
  const csmsCalls: RecordedCsmsCall[] = [];
  const replyIndexOfCall: number[] = []; // record index of each station CALL's reply, -1 if none
  const csmsRecordIndex: number[] = []; // record index of each CSMS CALL
  records.forEach((r, i) => {
    if (r.messageType !== "CALL" || r.action === undefined) return;
    if (r.messageId === undefined) return;
    if (r.direction === "cp-to-csms") {
      const reply = replyAt.get(i);
      const prevCall = calls.length > 0 ? calls[calls.length - 1] : undefined;
      const from = prevCall ? prevCall.recordIndex : -1;
      const awaits: number[] = [];
      replyIndexOfCall.forEach((at, m) => {
        if (at > from && at < i) awaits.push(m);
      });
      const awaitsCsms: number[] = [];
      csmsRecordIndex.forEach((at, k) => {
        if (at > from && at < i) awaitsCsms.push(k);
      });
      const before = i > 0 ? time(records[i - 1]) : undefined;
      const own = time(r);
      const previousOwn = prevCall?.timestampMs;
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
        awaitsCsms,
        sincePreviousCallMs:
          previousOwn !== undefined && own !== undefined
            ? Math.max(0, own - previousOwn)
            : 0,
        ...(reply !== undefined
          ? { recordedReply: toReply(records[reply]) }
          : {}),
      });
      replyIndexOfCall.push(reply ?? -1);
    } else {
      const reply = replyAt.get(i);
      csmsRecordIndex.push(i);
      csmsCalls.push({
        index: csmsCalls.length,
        messageId: r.messageId,
        action: r.action,
        payload: r.payload,
        ...(reply !== undefined ? { reply: toReply(records[reply]) } : {}),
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
