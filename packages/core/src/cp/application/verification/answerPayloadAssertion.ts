/**
 * `payload_match` with `of: "response"` (schema 1.14): a partial match on the
 * payload of the CALLRESULT that answered a CALL, where the plain
 * `payload_match` reads the CALL itself. Split out of ScenarioAssertions.ts to
 * keep that file under the line limit.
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
  firstPartialMismatch,
  type PartialMismatch,
} from "../../../scenario/deepPartialMatch";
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
  const expected = excerpt(at(redactSensitiveValue(expectedRoot), m.path));
  if (m.kind === "missing") return `${field} is missing (expected ${expected})`;
  const actual = at(redactSensitiveValue(actualRoot), m.path);
  if (m.kind === "length") {
    return `${field}: expected an array of ${(m.expected as unknown[]).length} item(s), got ${(m.actual as unknown[]).length}: ${excerpt(actual)}`;
  }
  return `${field}: expected ${expected}, got ${excerpt(actual)}`;
}

type Answer =
  | { readonly call: CallFrame; readonly ok: true; readonly refs: number[] }
  | {
      readonly call: CallFrame;
      readonly ok: false;
      readonly why: string;
      readonly refs: number[];
    };

function judge(
  spec: AssertionSpec,
  frames: readonly Frame[],
  call: CallFrame,
  payload: Record<string, unknown>,
): Answer {
  const response = findResponseFor(frames, call);
  if (!response) {
    return {
      call,
      ok: false,
      why: `no answer to ${spec.action} (uniqueId=${call.uniqueId})`,
      refs: frameIndices(frames, call),
    };
  }
  const refs = frameIndices(frames, call, response);
  if (response.kind === "callerror") {
    return {
      call,
      ok: false,
      why: `expected CALLRESULT to ${spec.action} (uniqueId=${call.uniqueId}), got CALLERROR ${response.errorCode}`,
      refs,
    };
  }
  const m = firstPartialMismatch(payload, response.payload);
  return m === undefined
    ? { call, ok: true, refs }
    : {
        call,
        ok: false,
        why: `answer to ${spec.action} (uniqueId=${call.uniqueId}): ${describeMismatch(m, payload, response.payload)}`,
        refs,
      };
}

/** Evaluates a well-formed `payload_match` whose `of` is `"response"`. */
export function evaluateAnswerPayloadMatch(
  spec: AssertionSpec & {
    action: string;
    payload: Record<string, unknown>;
  },
  frames: readonly Frame[],
): AssertionResult {
  const direction: Direction = spec.direction ?? "sent";
  const description = `${spec.action} answer payload matches`;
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
    const answers = calls.map((c) => judge(spec, frames, c, spec.payload));
    const hit = answers.find((a) => a.ok);
    if (hit)
      return makeResult(spec, "passed", description, undefined, hit.refs);
    const first = answers[0] as Extract<Answer, { ok: false }>;
    return makeResult(
      spec,
      "failed",
      description,
      `none of the answers to the ${calls.length} ${direction} ${spec.action} CALL(s) matched the expected subset; first: ${first.why}`,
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
  const answer = judge(spec, frames, call, spec.payload);
  return answer.ok
    ? makeResult(spec, "passed", description, undefined, answer.refs)
    : makeResult(spec, "failed", description, answer.why, answer.refs);
}
