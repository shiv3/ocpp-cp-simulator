import type { FrameRecord } from "./driver";
import { isNotPassed } from "./outcome";
import type { TemplateResult } from "./runSuite";

const PAYLOAD_LIMIT = 1000;

/** One frame as a line of text: `#seq ts direction kind action payload`. */
export function frameLine(frame: FrameRecord): string {
  const head = `#${frame.seq} ${frame.ts} ${frame.direction} ${frame.kind}`;
  const what =
    frame.kind === "callerror"
      ? `${frame.errorCode ?? ""} ${frame.errorDescription ?? ""}`.trim()
      : (frame.action ?? "");
  let payload = "";
  if (frame.payload !== undefined) {
    const json = JSON.stringify(frame.payload) ?? "";
    payload =
      json.length > PAYLOAD_LIMIT ? `${json.slice(0, PAYLOAD_LIMIT)}...` : json;
  }
  return [head, what, payload].filter((p) => p !== "").join(" ");
}

/** The frames the failed assertions point at (`frameRefs`), in order. */
export function referencedFrames(result: TemplateResult): FrameRecord[] {
  const run = result.run;
  if (!run) return [];
  const refs = new Set<number>();
  for (const a of run.assertions.filter(isNotPassed)) {
    for (const ref of a.frameRefs ?? []) refs.add(ref);
  }
  return run.transcript.filter((f) => refs.has(f.seq));
}

/**
 * Up to `count` frames of the transcript around the first frame a failed
 * assertion points at (the last frames when none does), with the pointed-at
 * frames marked.
 */
export function framesAroundFailure(
  result: TemplateResult,
  count = 10,
): Array<{ frame: FrameRecord; referenced: boolean }> {
  const run = result.run;
  if (!run || run.transcript.length === 0) return [];
  const refs = new Set(referencedFrames(result).map((f) => f.seq));
  const transcript = run.transcript;
  let anchor = transcript.length - 1;
  const first = transcript.findIndex((f) => refs.has(f.seq));
  if (first >= 0) anchor = first;
  const start = Math.max(
    0,
    Math.min(anchor - Math.floor(count / 2), transcript.length - count),
  );
  return transcript.slice(start, start + count).map((frame) => ({
    frame,
    referenced: refs.has(frame.seq),
  }));
}
