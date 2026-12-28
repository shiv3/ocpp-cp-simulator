/**
 * The `response_time` assertion (schema 1.14), split out of ScenarioAssertions.ts.
 */

import {
  findAllCalls,
  findCall,
  findResponseFor,
  type CallFrame,
  type Direction,
  type Frame,
} from "./ocpp";
import type { AssertionResult, AssertionSpec } from "../scenario/ScenarioTypes";
import { frameIndices, makeResult, numericOccurrence } from "./assertionResult";

/** Capture time of a frame in ms: its `at` when the station runs on a clock of
 *  its own, else the wire log timestamp. NaN when that does not parse. */
export function frameTimeMs(frame: Frame): number {
  return frame.at ?? Date.parse(frame.timestamp);
}

/** The answer to `call`, unless a later CALL with the same id and direction
 *  comes first: a repeated message id is a new request, and an answer after it
 *  belongs to that one, so this CALL went unanswered. */
function answerOf(
  frames: readonly Frame[],
  call: CallFrame,
): Frame | undefined {
  const answer = findResponseFor(frames, call);
  if (!answer) return undefined;
  const from = frames.indexOf(call) + 1;
  const to = frames.indexOf(answer);
  for (let i = from; i < to; i++) {
    const f = frames[i];
    if (
      f.kind === "call" &&
      f.direction === call.direction &&
      f.uniqueId === call.uniqueId
    ) {
      return undefined;
    }
  }
  return answer;
}

/**
 * `response_time` (schema 1.14): how long the answer to a CALL took, read from
 * the capture times of the CALL and its answer in the transcript -- not from
 * when the assertion runs. `occurrence` picks the Nth CALL of `action`; `"any"`
 * passes when some CALL was answered within `maxMs`, `"all"` when every one
 * was. A CALL nobody answered has no response time and fails; so does an
 * `action` that was never called. The bound itself passes.
 */
export function evaluateResponseTime(
  spec: AssertionSpec,
  frames: readonly Frame[],
  action: string,
  maxMs: number,
  direction: Direction,
): AssertionResult {
  const description = `${action} answered within ${maxMs} ms`;
  const mode =
    spec.occurrence === "any" || spec.occurrence === "all"
      ? spec.occurrence
      : undefined;
  const calls = mode
    ? findAllCalls(frames, direction, action)
    : [findCall(frames, direction, action, numericOccurrence(spec))].filter(
        (c): c is CallFrame => c !== undefined,
      );
  if (calls.length === 0) {
    return makeResult(
      spec,
      "failed",
      description,
      `no ${direction} CALL found for action=${action}` +
        (mode ? "" : ` (occurrence ${numericOccurrence(spec)})`),
    );
  }

  const measured: Array<{ call: CallFrame; ms: number; answer: Frame }> = [];
  const unanswered: CallFrame[] = [];
  for (const call of calls) {
    const answer = answerOf(frames, call);
    if (!answer) {
      unanswered.push(call);
      continue;
    }
    const ms = frameTimeMs(answer) - frameTimeMs(call);
    if (!Number.isFinite(ms) || ms < 0) {
      return makeResult(
        spec,
        "failed",
        description,
        `cannot measure ${action} (uniqueId=${call.uniqueId}): ${Number.isFinite(ms) ? `the answer is stamped ${-ms} ms before the CALL` : "a frame has no usable timestamp"}`,
        frameIndices(frames, call, answer),
      );
    }
    measured.push({ call, ms, answer });
  }
  const within = measured.filter((m) => m.ms <= maxMs);
  const refs = frameIndices(
    frames,
    ...measured.flatMap((m) => [m.call, m.answer]),
    ...unanswered,
  );
  const shown = (ms: number) => `${ms} ms (max ${maxMs})`;

  if (mode === "any") {
    if (within.length > 0) {
      const fastest = Math.min(...within.map((m) => m.ms));
      return {
        ...makeResult(
          spec,
          "passed",
          description,
          `fastest answer ${shown(fastest)}`,
          refs,
        ),
        measuredMs: fastest,
      };
    }
    const fastest = measured.length
      ? Math.min(...measured.map((m) => m.ms))
      : undefined;
    return {
      ...makeResult(
        spec,
        "failed",
        description,
        fastest === undefined
          ? `none of the ${calls.length} ${action} CALL(s) was answered`
          : `fastest answer ${shown(fastest)}`,
        refs,
      ),
      ...(fastest === undefined ? {} : { measuredMs: fastest }),
    };
  }

  // A single CALL, or every CALL.
  const slowest = measured.length
    ? Math.max(...measured.map((m) => m.ms))
    : undefined;
  const problems: string[] = [];
  if (unanswered.length > 0) {
    problems.push(
      `no answer for ${unanswered.length} ${action} CALL(s) (uniqueId=${unanswered.map((c) => c.uniqueId).join(", ")})`,
    );
  }
  if (within.length < measured.length) {
    problems.push(`slowest answer ${shown(slowest as number)}`);
  }
  const passed = problems.length === 0;
  const detail = passed
    ? mode === "all"
      ? `${calls.length} answer(s), slowest ${shown(slowest as number)}`
      : `measured ${shown(slowest as number)}`
    : problems.join("; ");
  return {
    ...makeResult(
      spec,
      passed ? "passed" : "failed",
      description,
      detail,
      refs,
    ),
    ...(slowest === undefined ? {} : { measuredMs: slowest }),
  };
}
