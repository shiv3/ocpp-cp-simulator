/**
 * The `station_state` assertion (schema 1.14): a quantity of the
 * bound connector judged at one instant or over a window of the run, from the
 * samples a {@link StationObserver} took. Semantics: docs/concepts/scenario-format.md,
 * "Station state, message intervals and recovery time".
 *
 * The samples form a step function: the value at time `t` is the latest
 * sample taken at or before `t`. A window that the run did not cover is never
 * a pass: it fails with a detail that starts with "not evaluated".
 */

import { findCall, type Frame } from "./ocpp";
import { frameTimeMs } from "./responseTimeAssertion";
import { frameIndices, makeResult } from "./assertionResult";
import type {
  AssertionAnchor,
  AssertionResult,
  AssertionSpec,
  StationQuantity,
} from "../scenario/ScenarioTypes";
import type { RunObservations, StationSample } from "./stationObservations";

const QUANTITIES: readonly StationQuantity[] = [
  "acceptedW",
  "offeredW",
  "currentA",
  "offeredCurrentA",
  "scheduleLimitW",
  "boundW",
  "soc",
  "activePhases",
  "status",
  "limitedBy",
  "energyWh",
];
const EVENTS = [
  "connected",
  "reconnected",
  "disconnected",
  "power_lost",
  "power_restored",
];

const isNonNegative = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** The problem with an anchor, or null. */
export function anchorProblem(
  anchor: AssertionAnchor | undefined,
): string | null {
  if (anchor === undefined) return null;
  if (typeof anchor !== "object" || anchor === null) {
    return "'anchor' must be an object";
  }
  const hasAction = typeof anchor.action === "string" && anchor.action !== "";
  const hasEvent = anchor.event !== undefined;
  if (hasAction === hasEvent) {
    return "'anchor' takes either 'action' or 'event'";
  }
  if (hasEvent && !EVENTS.includes(anchor.event as string)) {
    return `'anchor.event' must be one of ${EVENTS.join(", ")}`;
  }
  if (
    anchor.occurrence !== undefined &&
    !(Number.isInteger(anchor.occurrence) && anchor.occurrence >= 0)
  ) {
    return "'anchor.occurrence' must be a whole number of at least 0";
  }
  return null;
}

/**
 * Why a `station_state` spec cannot be evaluated, or null when it is well
 * formed. Run at the start of a run (logged) and again when it is judged.
 */
export function stationStateProblem(spec: AssertionSpec): string | null {
  if (!QUANTITIES.includes(spec.quantity as StationQuantity)) {
    return `station_state requires 'quantity', one of ${QUANTITIES.join(", ")}`;
  }
  const hasEquals = spec.equals !== undefined;
  if (!hasEquals && spec.min === undefined && spec.max === undefined) {
    return "station_state requires 'equals', 'min' or 'max'";
  }
  if (
    hasEquals &&
    spec.equals !== null &&
    typeof spec.equals !== "string" &&
    !isFiniteNumber(spec.equals)
  ) {
    return "station_state 'equals' must be a number, a string or null";
  }
  for (const key of ["min", "max"] as const) {
    if (spec[key] !== undefined && !isFiniteNumber(spec[key])) {
      return `station_state '${key}' must be a number`;
    }
  }
  if (
    spec.min !== undefined &&
    spec.max !== undefined &&
    (spec.min as number) > (spec.max as number)
  ) {
    return "station_state 'min' is above 'max'";
  }
  if (spec.tolerance !== undefined) {
    const t = spec.tolerance;
    if (
      typeof t !== "object" ||
      t === null ||
      (t.abs === undefined && t.pct === undefined) ||
      (t.abs !== undefined && !isNonNegative(t.abs)) ||
      (t.pct !== undefined && !isNonNegative(t.pct))
    ) {
      return "station_state 'tolerance' takes 'abs' and/or 'pct', numbers of at least 0";
    }
    if (!isFiniteNumber(spec.equals)) {
      return "station_state 'tolerance' needs a numeric 'equals'";
    }
  }
  const window = spec.window ?? "at";
  if (window !== "at" && window !== "holds" && window !== "reaches") {
    return 'station_state \'window\' must be "at", "holds" or "reaches"';
  }
  if (window !== "at" && !isNonNegative(spec.durationMs)) {
    return `station_state window "${window}" requires a non-negative 'durationMs'`;
  }
  if (window === "at" && spec.durationMs !== undefined) {
    return 'station_state \'durationMs\' belongs to window "holds" or "reaches"';
  }
  if (spec.afterMs !== undefined && !isNonNegative(spec.afterMs)) {
    return "station_state 'afterMs' must be a number of at least 0";
  }
  return anchorProblem(spec.anchor);
}

/** The anchor time in the observation time base, or a reason it is absent. */
export function anchorTime(
  anchor: AssertionAnchor | undefined,
  frames: readonly Frame[],
  obs: RunObservations,
): { t: number; label: string; frame?: Frame } | { missing: string } {
  if (!anchor) return { t: obs.startedAt, label: "the start of the run" };
  const occurrence = anchor.occurrence ?? 0;
  if (anchor.event) {
    const hits = obs.events.filter((e) => e.kind === anchor.event);
    const hit = hits[occurrence];
    return hit
      ? { t: hit.t, label: `${anchor.event} #${occurrence}` }
      : {
          missing: `anchor not found: ${anchor.event} #${occurrence} (${hits.length} in the run)`,
        };
  }
  const direction = anchor.direction ?? "sent";
  const call = findCall(frames, direction, anchor.action as string, occurrence);
  if (!call) {
    return {
      missing: `anchor not found: no ${direction} CALL for action=${anchor.action} (occurrence ${occurrence})`,
    };
  }
  const t = frameTimeMs(call);
  if (Number.isNaN(t)) {
    return { missing: `anchor ${anchor.action} has no capture time` };
  }
  return {
    t,
    label: `${direction} ${anchor.action} #${occurrence}`,
    frame: call,
  };
}

type Value = number | string | null;

function format(v: Value): string {
  if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
  return JSON.stringify(v);
}

/** The bound of a spec, as it reads in evidence. */
function boundText(spec: AssertionSpec): string {
  const parts: string[] = [];
  if (spec.equals !== undefined) {
    const t = spec.tolerance;
    if (t && isFiniteNumber(spec.equals)) {
      const slack = [
        t.abs !== undefined ? `${t.abs}` : null,
        t.pct !== undefined ? `${t.pct}%` : null,
      ].filter(Boolean);
      parts.push(`= ${format(spec.equals)} ± ${slack.join(" or ")}`);
    } else {
      parts.push(`= ${format(spec.equals as Value)}`);
    }
  }
  if (spec.min !== undefined) parts.push(`>= ${spec.min}`);
  if (spec.max !== undefined) parts.push(`<= ${spec.max}`);
  return parts.join(" and ");
}

/** Whether `v` passes the bounds of `spec`. */
export function valuePasses(spec: AssertionSpec, v: Value): boolean {
  if (spec.equals !== undefined) {
    const want = spec.equals;
    if (spec.tolerance && typeof want === "number") {
      if (typeof v !== "number") return false;
      const slack = Math.max(
        spec.tolerance.abs ?? 0,
        ((spec.tolerance.pct ?? 0) / 100) * Math.abs(want),
      );
      if (Math.abs(v - want) > slack) return false;
    } else if (v !== want) {
      return false;
    }
  }
  if (spec.min !== undefined && !(typeof v === "number" && v >= spec.min)) {
    return false;
  }
  if (spec.max !== undefined && !(typeof v === "number" && v <= spec.max)) {
    return false;
  }
  return true;
}

/** Index of the latest sample at or before `t`, -1 when none. */
function indexAt(samples: readonly StationSample[], t: number): number {
  let found = -1;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].t <= t) found = i;
    else break;
  }
  return found;
}

/** Station-clock seconds from `from` to `to`, as evidence text. */
function rel(obs: RunObservations, from: number, to: number): string {
  return `+${(((to - from) * obs.timeScale) / 1000).toFixed(3)} s`;
}

export function evaluateStationState(
  spec: AssertionSpec,
  frames: readonly Frame[],
  obs: RunObservations | undefined,
): AssertionResult {
  const fallback = spec.description ?? `assertion ${spec.id}`;
  const problem = stationStateProblem(spec);
  if (problem) return makeResult(spec, "failed", fallback, problem);
  const quantity = spec.quantity as StationQuantity;
  const window = spec.window ?? "at";
  const bound = boundText(spec);
  const description =
    window === "at"
      ? `${quantity} ${bound}`
      : `${quantity} ${bound} ${window === "holds" ? "for" : "within"} ${spec.durationMs} ms`;

  if (!obs || !obs.samples) {
    return makeResult(
      spec,
      "failed",
      description,
      "not evaluated: this run took no station samples (the runner records none)",
    );
  }
  const samples = obs.samples;
  const anchor = anchorTime(spec.anchor, frames, obs);
  if ("missing" in anchor) {
    return makeResult(spec, "failed", description, anchor.missing);
  }
  const refs = anchor.frame ? frameIndices(frames, anchor.frame) : undefined;
  const scale = obs.timeScale > 0 ? obs.timeScale : 1;
  const t0 = anchor.t + (spec.afterMs ?? 0) / scale;
  const covered = obs.samplesTruncatedAt ?? obs.endedAt;
  const read = (s: StationSample): Value => s[quantity];
  const result = (
    status: "passed" | "failed",
    evidence: string,
    detail?: string,
    measuredMs?: number,
  ): AssertionResult => ({
    ...makeResult(
      spec,
      status,
      description,
      status === "failed" ? (detail ?? evidence) : undefined,
      refs,
    ),
    evidence,
    ...(measuredMs !== undefined ? { measuredMs } : {}),
  });
  const notCovered = (until: number) =>
    `not evaluated: the run ${obs.samplesTruncatedAt !== undefined ? "stopped sampling" : "ended"} at ${rel(obs, anchor.t, covered)} from ${anchor.label}, before ${rel(obs, anchor.t, until)}`;

  if (window === "at") {
    if (t0 > covered) {
      const why = notCovered(t0);
      return result("failed", why);
    }
    const i = indexAt(samples, t0);
    if (i < 0) {
      return result(
        "failed",
        `not evaluated: no sample at or before ${rel(obs, anchor.t, t0)}`,
      );
    }
    const v = read(samples[i]);
    const evidence = `${quantity} = ${format(v)} at ${rel(obs, anchor.t, t0)} from ${anchor.label}; expected ${bound}`;
    return result(valuePasses(spec, v) ? "passed" : "failed", evidence);
  }

  const t1 = t0 + (spec.durationMs as number) / scale;
  if (t0 > covered) return result("failed", notCovered(t0));
  const first = indexAt(samples, t0);
  // The value at t0, then every sample inside (t0, t1].
  const inWindow: StationSample[] = [];
  if (first >= 0) inWindow.push(samples[first]);
  for (let i = first + 1; i < samples.length && samples[i].t <= t1; i++) {
    inWindow.push(samples[i]);
  }
  if (inWindow.length === 0) {
    return result(
      "failed",
      `not evaluated: no sample at or before ${rel(obs, anchor.t, t0)}`,
    );
  }

  if (window === "holds") {
    const bad = inWindow.find((s) => !valuePasses(spec, read(s)));
    if (bad) {
      const at = Math.max(bad.t, t0);
      return result(
        "failed",
        `${quantity} = ${format(read(bad))} at ${rel(obs, anchor.t, at)} from ${anchor.label}; expected ${bound} from ${rel(obs, anchor.t, t0)} to ${rel(obs, anchor.t, t1)}`,
      );
    }
    if (t1 > covered) return result("failed", notCovered(t1));
    const numbers = inWindow
      .map(read)
      .filter((v): v is number => typeof v === "number");
    const range =
      numbers.length > 0
        ? `${quantity} between ${format(Math.min(...numbers))} and ${format(Math.max(...numbers))}`
        : `${quantity} = ${format(read(inWindow[0]))}`;
    return result(
      "passed",
      `${range} over ${inWindow.length} sample(s) from ${rel(obs, anchor.t, t0)} to ${rel(obs, anchor.t, t1)} after ${anchor.label}; expected ${bound}`,
    );
  }

  // reaches
  const hit = inWindow.find((s) => valuePasses(spec, read(s)));
  if (hit) {
    const at = Math.max(hit.t, t0);
    const ms = Math.round((at - t0) * scale);
    return result(
      "passed",
      `${quantity} = ${format(read(hit))} reached ${ms} ms after ${rel(obs, anchor.t, t0)} from ${anchor.label}; expected ${bound} within ${spec.durationMs} ms`,
      undefined,
      ms,
    );
  }
  if (t1 > covered) {
    return result(
      "failed",
      `${notCovered(t1)}; not reached by then (last ${quantity} = ${format(read(inWindow[inWindow.length - 1]))})`,
    );
  }
  return result(
    "failed",
    `${quantity} never ${bound} from ${rel(obs, anchor.t, t0)} to ${rel(obs, anchor.t, t1)} after ${anchor.label} (last ${format(read(inWindow[inWindow.length - 1]))})`,
  );
}
