/**
 * The `payload_match` assertion: a partial match on the payload of a CALL, or
 * with `of: "response"` (schema 1.14) on the CALLRESULT that answered it.
 * Since 1.14 a value of `payload` may be a `$match` matcher and `occurrence`
 * may be `"all"`. Split out of ScenarioAssertions.ts to keep that file under
 * the line limit.
 */

import type { AssertionResult, AssertionSpec } from "../scenario/ScenarioTypes";
import { frameIndices, makeResult, numericOccurrence } from "./assertionResult";
import {
  findAllCalls,
  findCall,
  findResponseFor,
  type CallFrame,
  type Direction,
  type Frame,
} from "./ocpp";
import {
  deepPartialMatch,
  firstPartialMismatch,
  type PartialMismatch,
} from "../../../scenario/deepPartialMatch";
import { describeMatcher, MatcherError } from "../../../scenario/valueMatch";
import { redactSensitiveValue } from "../../shared/redaction";

/** Longest value excerpt a failure detail shows. */
const EXCERPT_CHARS = 120;

/** The value at `path` (as {@link firstPartialMismatch} writes it). */
function at(root: unknown, path: string): unknown {
  if (path === "") return root;
  let value: unknown = root;
  for (const part of path.match(/[^.[\]]+/g) ?? []) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function excerpt(value: unknown): string {
  const text = value === undefined ? "undefined" : JSON.stringify(value);
  return text.length > EXCERPT_CHARS
    ? `${text.slice(0, EXCERPT_CHARS)}...`
    : text;
}

/**
 * Names the field that differs. Both sides are shown as the transcript shows
 * them: read from the redacted payloads, so a password the answer carries
 * stays out of the detail.
 */
export function describeMismatch(
  m: PartialMismatch,
  expectedRoot: unknown,
  actualRoot: unknown,
): string {
  const field = m.path === "" ? "the payload" : `field ${m.path}`;
  if (m.kind === "matcher") {
    const actual = at(redactSensitiveValue(actualRoot), m.path);
    return `${field}: expected ${describeMatcher(m.expected)}, got ${m.actual === undefined ? "nothing (missing)" : excerpt(actual)}`;
  }
  const expected = excerpt(at(redactSensitiveValue(expectedRoot), m.path));
  if (m.kind === "missing") return `${field} is missing (expected ${expected})`;
  const actual = at(redactSensitiveValue(actualRoot), m.path);
  if (m.kind === "length") {
    return `${field}: expected an array of ${(m.expected as unknown[]).length} item(s), got ${(m.actual as unknown[]).length}: ${excerpt(actual)}`;
  }
  return `${field}: expected ${expected}, got ${excerpt(actual)}`;
}

/** Matchers count in every payload_match since schema 1.14. */
const MATCHERS = { matchers: true } as const;

/** One CALL judged: the frames it is about, and why it failed. */
interface Judged {
  readonly ok: boolean;
  readonly why: string;
  readonly refs: number[];
}

function judgeAnswer(
  spec: AssertionSpec,
  frames: readonly Frame[],
  call: CallFrame,
  payload: Record<string, unknown>,
): Judged {
  const response = findResponseFor(frames, call);
  if (!response) {
    return {
      ok: false,
      why: `no answer to ${spec.action} (uniqueId=${call.uniqueId})`,
      refs: frameIndices(frames, call),
    };
  }
  const refs = frameIndices(frames, call, response);
  if (response.kind === "callerror") {
    return {
      ok: false,
      why: `expected CALLRESULT to ${spec.action} (uniqueId=${call.uniqueId}), got CALLERROR ${response.errorCode}`,
      refs,
    };
  }
  const m = firstPartialMismatch(payload, response.payload, "", MATCHERS);
  return m === undefined
    ? { ok: true, why: "", refs }
    : {
        ok: false,
        why: `answer to ${spec.action} (uniqueId=${call.uniqueId}): ${describeMismatch(m, payload, response.payload)}`,
        refs,
      };
}

function judgeCall(
  spec: AssertionSpec,
  frames: readonly Frame[],
  call: CallFrame,
  payload: Record<string, unknown>,
): Judged {
  const m = firstPartialMismatch(payload, call.payload, "", MATCHERS);
  return {
    ok: m === undefined,
    why:
      m === undefined
        ? ""
        : `${spec.action} (uniqueId=${call.uniqueId}): ${describeMismatch(m, payload, call.payload)}`,
    refs: frameIndices(frames, call),
  };
}

type WellFormed = AssertionSpec & {
  action: string;
  payload: Record<string, unknown>;
};

/**
 * Evaluates a well-formed `payload_match` (action and payload present, `of`
 * absent, "call" or "response"). The details of a plain CALL match with an
 * index or `"any"` are the ones it had before 1.14; the new forms name the
 * field that differs. A malformed matcher fails with its reason.
 */
export function evaluatePayloadMatch(
  spec: WellFormed,
  frames: readonly Frame[],
): AssertionResult {
  try {
    return spec.of === "response"
      ? evaluateAnswers(spec, frames)
      : evaluateCalls(spec, frames);
  } catch (err) {
    if (!(err instanceof MatcherError)) throw err;
    return makeResult(
      spec,
      "failed",
      spec.description ?? `assertion ${spec.id}`,
      `payload_match: ${err.message}`,
    );
  }
}

function evaluateCalls(
  spec: WellFormed,
  frames: readonly Frame[],
): AssertionResult {
  const direction: Direction = spec.direction ?? "sent";
  const description = `${spec.action} payload matches`;
  if (spec.occurrence === "any") {
    const calls = findAllCalls(frames, direction, spec.action);
    const hit = calls.find((c) =>
      deepPartialMatch(spec.payload, c.payload, MATCHERS),
    );
    if (hit) {
      return makeResult(
        spec,
        "passed",
        description,
        undefined,
        frameIndices(frames, hit),
      );
    }
    return makeResult(
      spec,
      "failed",
      description,
      calls.length === 0
        ? `no ${direction} CALL found for action=${spec.action}`
        : `none of the ${calls.length} ${direction} ${spec.action} CALL(s) matched the expected subset`,
      frameIndices(frames, ...calls),
    );
  }
  if (spec.occurrence === "all") {
    return every(spec, frames, direction, description, judgeCall);
  }
  const occurrence = numericOccurrence(spec);
  const call = findCall(frames, direction, spec.action, occurrence);
  if (!call) {
    return makeResult(
      spec,
      "failed",
      description,
      `no ${direction} CALL found for action=${spec.action} (occurrence ${occurrence})`,
    );
  }
  const payloadRefs = frameIndices(frames, call);
  return deepPartialMatch(spec.payload, call.payload, MATCHERS)
    ? makeResult(spec, "passed", description, undefined, payloadRefs)
    : makeResult(
        spec,
        "failed",
        description,
        `payload for ${spec.action} (uniqueId=${call.uniqueId}) did not match expected subset`,
        payloadRefs,
      );
}

/** `occurrence: "all"`: every CALL of the action passes; none at all fails. */
function every(
  spec: WellFormed,
  frames: readonly Frame[],
  direction: Direction,
  description: string,
  judge: typeof judgeCall,
): AssertionResult {
  const calls = findAllCalls(frames, direction, spec.action);
  if (calls.length === 0) {
    return makeResult(
      spec,
      "failed",
      description,
      `no ${direction} CALL found for action=${spec.action}`,
    );
  }
  const judged = calls.map((c) => judge(spec, frames, c, spec.payload));
  const failed = judged.filter((j) => !j.ok);
  if (failed.length === 0) {
    return makeResult(
      spec,
      "passed",
      description,
      undefined,
      judged.flatMap((j) => j.refs),
    );
  }
  return makeResult(
    spec,
    "failed",
    description,
    `${failed.length} of the ${calls.length} ${direction} ${spec.action} CALL(s) did not match; first: ${failed[0].why}`,
    failed.flatMap((j) => j.refs),
  );
}

function evaluateAnswers(
  spec: WellFormed,
  frames: readonly Frame[],
): AssertionResult {
  const direction: Direction = spec.direction ?? "sent";
  const description = `${spec.action} answer payload matches`;
  if (spec.occurrence === "all") {
    return every(spec, frames, direction, description, judgeAnswer);
  }
  if (spec.occurrence === "any") {
    const calls = findAllCalls(frames, direction, spec.action);
    if (calls.length === 0) {
      return makeResult(
        spec,
        "failed",
        description,
        `no ${direction} CALL found for action=${spec.action}`,
      );
    }
    const answers = calls.map((c) =>
      judgeAnswer(spec, frames, c, spec.payload),
    );
    const hit = answers.find((a) => a.ok);
    if (hit)
      return makeResult(spec, "passed", description, undefined, hit.refs);
    return makeResult(
      spec,
      "failed",
      description,
      `none of the answers to the ${calls.length} ${direction} ${spec.action} CALL(s) matched the expected subset; first: ${answers[0].why}`,
      answers.flatMap((a) => a.refs),
    );
  }
  const occurrence = numericOccurrence(spec);
  const call = findCall(frames, direction, spec.action, occurrence);
  if (!call) {
    return makeResult(
      spec,
      "failed",
      description,
      `no ${direction} CALL found for action=${spec.action} (occurrence ${occurrence})`,
    );
  }
  const answer = judgeAnswer(spec, frames, call, spec.payload);
  return answer.ok
    ? makeResult(spec, "passed", description, undefined, answer.refs)
    : makeResult(spec, "failed", description, answer.why, answer.refs);
}
