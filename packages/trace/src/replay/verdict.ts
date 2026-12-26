/**
 * The verdict of a replay: what the live CSMS did compared with the
 * recording. Pure data in, pure data out.
 *
 * "Reply status fields": in a CALLRESULT every string at a key named
 * `status` or ending in `Status`, wherever it is nested (`idTagInfo.status`,
 * `idTokenInfo.status`, `chargingProfileStatus`, ...); in a CALLERROR the
 * `errorCode`. Other members (ids the CSMS assigns, times, intervals) are not
 * compared.
 */
import type { RecordedReply } from "./types";

export interface Difference {
  readonly path: string;
  readonly recorded: unknown;
  readonly live: unknown;
}

export type CallOutcome =
  /** Reply status fields equal. */
  | "equal"
  /** Reply status fields (or the kind of reply) differ. */
  | "different"
  /** No reply within the reply timeout. */
  | "no-reply"
  /** The recording has no reply to this CALL; nothing to compare (not a divergence). */
  | "no-recorded-reply"
  /** The replay stopped before the reply came ({@link ReplayVerdict.aborted}). */
  | "abandoned";

export interface CallVerdict {
  readonly index: number;
  readonly action: string;
  /** Message id of the CALL in the recording. */
  readonly recordedMessageId: string;
  /** Message id the CALL carried on the wire in the replay. */
  readonly sentMessageId: string;
  readonly outcome: CallOutcome;
  readonly differences: readonly Difference[];
}

export interface CsmsCallVerdict {
  readonly action: string;
  readonly liveMessageId: string;
  readonly result: "matched" | "out-of-order" | "extra";
  /** Position among the recording's CSMS CALLs, when matched. */
  readonly recordedIndex?: number;
  /** What the replay answered. */
  readonly answered: "recorded" | "no-recorded-reply" | "not-implemented";
}

export interface MissingCsmsCall {
  readonly index: number;
  readonly action: string;
}

export interface ReplayVerdict {
  readonly reproduced: boolean;
  readonly chargePointId: string;
  readonly ocppVersion: string;
  readonly calls: readonly CallVerdict[];
  readonly csmsCalls: readonly CsmsCallVerdict[];
  readonly missingCsmsCalls: readonly MissingCsmsCall[];
  /** Why the replay stopped before the end, when it did. */
  readonly aborted?: string;
  readonly summary: {
    readonly calls: number;
    readonly equal: number;
    readonly different: number;
    readonly noReply: number;
    readonly noRecordedReply: number;
    readonly abandoned: number;
    readonly csmsMatched: number;
    readonly csmsOutOfOrder: number;
    readonly csmsExtra: number;
    readonly csmsMissing: number;
  };
}

const isStatusKey = (key: string): boolean =>
  key === "status" || key.endsWith("Status");

/** `path -> value` of every status field of a CALLRESULT payload. */
export function statusFields(payload: unknown): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${path}[${i}]`));
    } else if (typeof v === "object" && v !== null) {
      for (const [k, item] of Object.entries(v)) {
        const next = path === "" ? k : `${path}.${k}`;
        if (isStatusKey(k) && typeof item === "string") out.set(next, item);
        else walk(item, next);
      }
    }
  };
  walk(payload, "");
  return out;
}

/** What differs between the recorded and the live reply (empty = equal). */
export function compareReplies(
  recorded: RecordedReply,
  live: RecordedReply,
): Difference[] {
  if (recorded.kind !== live.kind)
    return [{ path: "(reply)", recorded: recorded.kind, live: live.kind }];
  if (recorded.kind === "CALLERROR")
    return recorded.errorCode === live.errorCode
      ? []
      : [
          {
            path: "errorCode",
            recorded: recorded.errorCode,
            live: live.errorCode,
          },
        ];
  const was = statusFields(recorded.payload);
  const now = statusFields(live.payload);
  const diffs: Difference[] = [];
  for (const path of new Set([...was.keys(), ...now.keys()])) {
    if (was.get(path) !== now.get(path))
      diffs.push({ path, recorded: was.get(path), live: now.get(path) });
  }
  return diffs;
}

export function buildVerdict(input: {
  readonly chargePointId: string;
  readonly ocppVersion: string;
  readonly calls: readonly CallVerdict[];
  readonly csmsCalls: readonly CsmsCallVerdict[];
  readonly missing: readonly MissingCsmsCall[];
  readonly aborted?: string;
}): ReplayVerdict {
  const count = (o: CallOutcome) =>
    input.calls.filter((c) => c.outcome === o).length;
  const csms = (r: CsmsCallVerdict["result"]) =>
    input.csmsCalls.filter((c) => c.result === r).length;
  const summary = {
    calls: input.calls.length,
    equal: count("equal"),
    different: count("different"),
    noReply: count("no-reply"),
    noRecordedReply: count("no-recorded-reply"),
    abandoned: count("abandoned"),
    csmsMatched: csms("matched"),
    csmsOutOfOrder: csms("out-of-order"),
    csmsExtra: csms("extra"),
    csmsMissing: input.missing.length,
  };
  const reproduced =
    input.aborted === undefined &&
    summary.different === 0 &&
    summary.noReply === 0 &&
    summary.csmsOutOfOrder === 0 &&
    summary.csmsExtra === 0 &&
    summary.csmsMissing === 0;
  return {
    reproduced,
    chargePointId: input.chargePointId,
    ocppVersion: input.ocppVersion,
    calls: input.calls,
    csmsCalls: input.csmsCalls,
    missingCsmsCalls: input.missing,
    ...(input.aborted !== undefined ? { aborted: input.aborted } : {}),
    summary,
  };
}

const show = (v: unknown): string =>
  v === undefined ? "(absent)" : JSON.stringify(v);

/** Human-readable verdict; `maxShown` caps the listed problems. */
export function formatVerdict(v: ReplayVerdict, maxShown = 20): string {
  const s = v.summary;
  const lines: string[] = [];
  lines.push(
    v.reproduced
      ? `REPRODUCED: ${s.calls} CALLs of ${v.chargePointId} answered as recorded` +
          (v.csmsCalls.length > 0
            ? `, ${s.csmsMatched} CSMS CALLs matched`
            : "")
      : `DIVERGED: ${v.chargePointId}` +
          (v.aborted !== undefined ? ` (stopped: ${v.aborted})` : ""),
  );
  lines.push(
    `  CALLs: ${s.equal} equal, ${s.different} different, ${s.noReply} without reply, ${s.noRecordedReply} without recorded reply, ${s.abandoned} abandoned`,
    `  CSMS CALLs: ${s.csmsMatched} matched, ${s.csmsOutOfOrder} out of order, ${s.csmsExtra} extra, ${s.csmsMissing} missing`,
  );
  const problems: string[] = [];
  for (const c of v.calls) {
    if (c.outcome === "different")
      for (const d of c.differences)
        problems.push(
          `  CALL #${c.index + 1} ${c.action} (${c.recordedMessageId}): ${d.path} recorded ${show(d.recorded)}, live ${show(d.live)}`,
        );
    else if (c.outcome === "no-reply")
      problems.push(
        `  CALL #${c.index + 1} ${c.action} (${c.recordedMessageId}): no reply from the CSMS`,
      );
  }
  for (const c of v.csmsCalls) {
    if (c.result === "extra")
      problems.push(
        `  CSMS CALL ${c.action} (${c.liveMessageId}): not in the recording (answered ${c.answered})`,
      );
    else if (c.result === "out-of-order")
      problems.push(
        `  CSMS CALL ${c.action} (${c.liveMessageId}): arrived out of order (recorded as #${(c.recordedIndex ?? 0) + 1})`,
      );
  }
  for (const m of v.missingCsmsCalls)
    problems.push(
      `  CSMS CALL #${m.index + 1} ${m.action}: recorded, never sent by the CSMS`,
    );
  if (problems.length > 0) {
    lines.push("");
    lines.push(...problems.slice(0, maxShown));
    if (problems.length > maxShown)
      lines.push(`  ... ${problems.length - maxShown} more (--max-shown)`);
  }
  return `${lines.join("\n")}\n`;
}
