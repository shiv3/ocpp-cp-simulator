/**
 * Helpers shared by the assertion evaluators: building an
 * {@link AssertionResult} and pointing it at transcript frames.
 */

import type {
  AssertionResult,
  AssertionSpec,
  AssertionStatus,
} from "../scenario/ScenarioTypes";
import type { Frame } from "./ocpp";

export function makeResult(
  spec: AssertionSpec,
  status: AssertionStatus,
  defaultDescription: string,
  detail?: string,
  frameRefs?: number[],
): AssertionResult {
  return {
    id: spec.id,
    type: spec.type,
    status,
    description: spec.description ?? defaultDescription,
    detail,
    severity: spec.severity ?? "failure",
    // #240: only attach when a frame is actually relevant, so a "never sent"
    // miss or a malformed spec stays free of an empty array.
    ...(frameRefs && frameRefs.length > 0 ? { frameRefs } : {}),
  };
}

/** Capture-order indices (transcript `seq`) of the given frames, skipping any
 *  that aren't present. #240: lets an assertion result point at the exact
 *  transcript entries it matched. */
export function frameIndices(
  frames: readonly Frame[],
  ...found: ReadonlyArray<Frame | null | undefined>
): number[] {
  const out: number[] = [];
  for (const frame of found) {
    if (!frame) continue;
    const i = frames.indexOf(frame);
    if (i >= 0) out.push(i);
  }
  return out;
}

/** The occurrence index of a spec; `"any"` only means something to payload_match. */
export function numericOccurrence(spec: AssertionSpec): number {
  return typeof spec.occurrence === "number" ? spec.occurrence : 0;
}
