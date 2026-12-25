/**
 * The `message_interval` and `recovery_time` assertions (schema 1.15). Both
 * read capture times of transcript frames; `recovery_time` also reads the
 * station events of the run ({@link RunObservations}). Durations are
 * station-clock milliseconds (see stationObservations.ts for the time base),
 * rounded to whole milliseconds; a bound itself passes.
 */

import { findAllCalls, type CallFrame, type Frame } from "./ocpp";
import { frameTimeMs } from "./responseTimeAssertion";
import { frameIndices, makeResult } from "./assertionResult";
import type {
  AssertionResult,
  AssertionSpec,
  StationEventKind,
} from "../scenario/ScenarioTypes";
import type { RunObservations, StationEvent } from "./stationObservations";
import { deepPartialMatch } from "../../../scenario/deepPartialMatch";

const EVENTS: readonly StationEventKind[] = [
  "connected",
  "reconnected",
  "disconnected",
  "power_lost",
  "power_restored",
];

const isNonNegative = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

function boundsProblem(
  spec: AssertionSpec,
  requireMax: boolean,
): string | null {
  if (spec.minMs !== undefined && !isNonNegative(spec.minMs)) {
    return `${spec.type} 'minMs' must be a number of at least 0`;
  }
  if (spec.maxMs !== undefined && !isNonNegative(spec.maxMs)) {
    return `${spec.type} 'maxMs' must be a number of at least 0`;
  }
  if (requireMax && spec.maxMs === undefined) {
    return `${spec.type} requires 'maxMs'`;
  }
  if (spec.minMs === undefined && spec.maxMs === undefined) {
    return `${spec.type} requires 'minMs' or 'maxMs'`;
  }
  if (
    spec.minMs !== undefined &&
    spec.maxMs !== undefined &&
    spec.minMs > spec.maxMs
  ) {
    return `${spec.type} 'minMs' is above 'maxMs'`;
  }
  return null;
}

function boundText(spec: AssertionSpec): string {
  if (spec.minMs !== undefined && spec.maxMs !== undefined) {
    return `[${spec.minMs}, ${spec.maxMs}] ms`;
  }
  return spec.minMs !== undefined
    ? `>= ${spec.minMs} ms`
    : `<= ${spec.maxMs} ms`;
}

const within = (spec: AssertionSpec, ms: number): boolean =>
  (spec.minMs === undefined || ms >= spec.minMs) &&
  (spec.maxMs === undefined || ms <= spec.maxMs);

/** Why a `message_interval` spec cannot be evaluated, or null. */
export function messageIntervalProblem(spec: AssertionSpec): string | null {
  if (!spec.action) return "message_interval requires 'action'";
  if (
    spec.minCount !== undefined &&
    !(Number.isInteger(spec.minCount) && spec.minCount >= 2)
  ) {
    return "message_interval 'minCount' must be a whole number of at least 2";
  }
  if (
    spec.payload !== undefined &&
    (typeof spec.payload !== "object" ||
      spec.payload === null ||
      Array.isArray(spec.payload))
  ) {
    return "message_interval 'payload' must be an object";
  }
  return boundsProblem(spec, false);
}

/** Why a `recovery_time` spec cannot be evaluated, or null. */
export function recoveryTimeProblem(spec: AssertionSpec): string | null {
  if (!EVENTS.includes(spec.event as StationEventKind)) {
    return `recovery_time requires 'event', one of ${EVENTS.join(", ")}`;
  }
  if (!spec.action) return "recovery_time requires 'action'";
  if (
    spec.occurrence !== undefined &&
    !(Number.isInteger(spec.occurrence) && (spec.occurrence as number) >= 0)
  ) {
    return "recovery_time 'occurrence' must be a whole number of at least 0";
  }
  return boundsProblem(spec, true);
}

/**
 * `message_interval`: the CALLs of `action` in `direction` (default `"sent"`)
 * whose payload contains `payload` (the subset rule of `payload_match`), in
 * capture order. There must be at least `minCount` (default 2) of them, and
 * every spacing between two consecutive ones must lie within
 * [`minMs`, `maxMs`].
 */
export function evaluateMessageInterval(
  spec: AssertionSpec,
  frames: readonly Frame[],
  obs: RunObservations | undefined,
): AssertionResult {
  const fallback = spec.description ?? `assertion ${spec.id}`;
  const problem = messageIntervalProblem(spec);
  if (problem) return makeResult(spec, "failed", fallback, problem);
  const action = spec.action as string;
  const direction = spec.direction ?? "sent";
  const minCount = spec.minCount ?? 2;
  const bound = boundText(spec);
  const description = `${action} every ${bound} (at least ${minCount})`;
  const scale = obs && obs.timeScale > 0 ? obs.timeScale : 1;
  const calls = findAllCalls(frames, direction, action).filter(
    (c) =>
      spec.payload === undefined || deepPartialMatch(spec.payload, c.payload),
  );
  const times = calls.map(frameTimeMs);
  if (times.some(Number.isNaN)) {
    return makeResult(
      spec,
      "failed",
      description,
      `a ${action} CALL has no capture time`,
    );
  }
  const intervals: number[] = [];
  for (let i = 1; i < times.length; i++) {
    intervals.push(Math.round((times[i] - times[i - 1]) * scale));
  }
  const summary =
    intervals.length > 0
      ? `${calls.length} ${direction} ${action} CALL(s), spacing ${Math.min(...intervals)} to ${Math.max(...intervals)} ms; expected ${bound}`
      : `${calls.length} ${direction} ${action} CALL(s); expected at least ${minCount}`;
  if (calls.length < minCount) {
    return {
      ...makeResult(
        spec,
        "failed",
        description,
        `only ${calls.length} matching ${direction} ${action} CALL(s), at least ${minCount} needed`,
        frameIndices(frames, ...calls),
      ),
      evidence: summary,
    };
  }
  const badIndex = intervals.findIndex((ms) => !within(spec, ms));
  if (badIndex >= 0) {
    const ms = intervals[badIndex];
    const pair: CallFrame[] = [calls[badIndex], calls[badIndex + 1]];
    return {
      ...makeResult(
        spec,
        "failed",
        description,
        `${ms} ms between ${action} #${badIndex} (uniqueId=${pair[0].uniqueId}) and #${badIndex + 1} (uniqueId=${pair[1].uniqueId}); expected ${bound}`,
        frameIndices(frames, ...pair),
      ),
      evidence: summary,
      measuredMs: ms,
    };
  }
  return {
    ...makeResult(
      spec,
      "passed",
      description,
      undefined,
      frameIndices(frames, ...calls),
    ),
    evidence: summary,
    measuredMs: Math.max(...intervals),
  };
}

/**
 * `recovery_time`: for each `event` of the run (or the `occurrence`-th one),
 * the time from the event to the first CALL of `action` in `direction`
 * (default `"sent"`) captured at or after it and before the next event of the
 * same kind. Every judged event must have such a CALL within
 * [`minMs`, `maxMs`]. No event, or an event without a CALL before the run
 * ended, fails.
 */
export function evaluateRecoveryTime(
  spec: AssertionSpec,
  frames: readonly Frame[],
  obs: RunObservations | undefined,
): AssertionResult {
  const fallback = spec.description ?? `assertion ${spec.id}`;
  const problem = recoveryTimeProblem(spec);
  if (problem) return makeResult(spec, "failed", fallback, problem);
  const event = spec.event as StationEventKind;
  const action = spec.action as string;
  const direction = spec.direction ?? "sent";
  const bound = boundText(spec);
  const description = `${action} ${bound} after ${event}`;
  if (!obs) {
    return makeResult(
      spec,
      "failed",
      description,
      "not evaluated: this run recorded no station events (the runner records none)",
    );
  }
  const scale = obs.timeScale > 0 ? obs.timeScale : 1;
  const all = obs.events.filter((e) => e.kind === event);
  const picked =
    typeof spec.occurrence === "number"
      ? all.slice(spec.occurrence, spec.occurrence + 1).map((e) => ({
          e,
          n: spec.occurrence as number,
        }))
      : all.map((e, n) => ({ e, n }));
  if (picked.length === 0) {
    return makeResult(
      spec,
      "failed",
      description,
      typeof spec.occurrence === "number"
        ? `no ${event} #${spec.occurrence} in the run (${all.length} seen)`
        : `no ${event} in the run`,
    );
  }
  const calls = findAllCalls(frames, direction, action);
  const ordered = all.every((e) => e.seq !== undefined);
  const measured: number[] = [];
  const refs: CallFrame[] = [];
  for (const { e, n } of picked) {
    const following = all[n + 1];
    const next = following?.t ?? Infinity;
    const call = ordered
      ? findInCaptureOrder(frames, calls, obs.events, e, following)
      : calls.find((c) => {
          const t = frameTimeMs(c);
          return t >= e.t && t < next;
        });
    if (!call) {
      return {
        ...makeResult(
          spec,
          "failed",
          description,
          `no ${direction} ${action} after ${event} #${n}${Number.isFinite(next) ? " before the next one" : " before the run ended"}`,
          frameIndices(frames, ...refs),
        ),
        evidence: `${measured.length} of ${picked.length} ${event}(s) recovered; expected ${bound}`,
      };
    }
    // A message captured before the event was noted (the station sends
    // BootNotification from the socket-open handler, before it announces
    // the connection) counts as 0 ms, never as a negative time.
    const ms = Math.max(0, Math.round((frameTimeMs(call) - e.t) * scale));
    refs.push(call);
    if (!within(spec, ms)) {
      return {
        ...makeResult(
          spec,
          "failed",
          description,
          `${action} (uniqueId=${call.uniqueId}) ${ms} ms after ${event} #${n}; expected ${bound}`,
          frameIndices(frames, call),
        ),
        evidence: `${ms} ms after ${event} #${n}; expected ${bound}`,
        measuredMs: ms,
      };
    }
    measured.push(ms);
  }
  const worst = Math.max(...measured);
  return {
    ...makeResult(
      spec,
      "passed",
      description,
      undefined,
      frameIndices(frames, ...refs),
    ),
    evidence: `${picked.length} ${event}(s), ${action} after ${measured.join(", ")} ms; expected ${bound}`,
    measuredMs: worst,
  };
}

/**
 * Index of the first transcript frame that belongs to the period opened by
 * `e`. For `connected`/`reconnected` that is the frame after the preceding
 * `disconnected` (or the start of the transcript): the station logs its
 * first messages on a new socket before it emits the connection event.
 * For every other kind it is the frame after the event itself.
 */
function periodStart(events: readonly StationEvent[], e: StationEvent): number {
  const seq = e.seq ?? 0;
  if (e.kind !== "connected" && e.kind !== "reconnected") return seq;
  let start = 0;
  for (const other of events) {
    if (other === e) break;
    if (other.kind === "disconnected" && other.seq !== undefined) {
      start = other.seq;
    }
  }
  return Math.min(start, seq);
}

/** First matching CALL captured in the period of `e`, before the period of
 *  the next event of the same kind. */
function findInCaptureOrder(
  frames: readonly Frame[],
  calls: readonly CallFrame[],
  events: readonly StationEvent[],
  e: StationEvent,
  following: StationEvent | undefined,
): CallFrame | undefined {
  const from = periodStart(events, e);
  const to = following ? periodStart(events, following) : Infinity;
  return calls.find((c) => {
    const i = frames.indexOf(c);
    return i >= from && i < to;
  });
}
