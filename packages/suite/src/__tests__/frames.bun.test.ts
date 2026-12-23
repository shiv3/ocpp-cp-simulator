import { describe, expect, it } from "bun:test";
import type { FrameRecord } from "../driver";
import { frameLine, framesAroundFailure, referencedFrames } from "../frames";
import type { TemplateResult } from "../runSuite";
import { run } from "./fakeDriver";

const frame = (seq: number, extra: Partial<FrameRecord> = {}): FrameRecord => ({
  seq,
  ts: "T",
  direction: "recv",
  kind: "call",
  uniqueId: `u${seq}`,
  action: "Reset",
  ...extra,
});

const result = (
  frames: FrameRecord[],
  refs: number[] | undefined,
  status: "failed" | "passed" | "blocked" | "skipped" = "failed",
): TemplateResult => ({
  templateId: "t",
  outcome: "FAIL",
  durationMs: 1,
  run: run("FAIL", {
    transcript: frames,
    assertions: [
      {
        id: "a",
        type: "x",
        status,
        description: "d",
        severity: "failure",
        ...(refs === undefined ? {} : { frameRefs: refs }),
      },
    ],
  }),
});

describe("frameLine", () => {
  it("is head, action and payload separated by spaces", () => {
    expect(frameLine(frame(3, { payload: { type: "Hard" } }))).toBe(
      '#3 T recv call Reset {"type":"Hard"}',
    );
  });
  it("shows error code and description for a callerror, not the action", () => {
    expect(
      frameLine(
        frame(1, {
          kind: "callerror",
          errorCode: "SecurityError",
          errorDescription: "no",
          action: "Reset",
        }),
      ),
    ).toBe("#1 T recv callerror SecurityError no");
  });
  it("a callerror with neither code nor description has no empty segment", () => {
    expect(frameLine(frame(1, { kind: "callerror", action: undefined }))).toBe(
      "#1 T recv callerror",
    );
  });
  it("omits the payload when there is none and cuts one over 1000 characters", () => {
    expect(frameLine(frame(2))).toBe("#2 T recv call Reset");
    const long = frameLine(frame(2, { payload: { s: "x".repeat(2000) } }));
    expect(long.endsWith("...")).toBe(true);
    const payload = long.slice("#2 T recv call Reset ".length);
    expect(payload.length).toBe(1003);
  });
});

describe("referencedFrames", () => {
  it("is empty without a run record", () => {
    expect(
      referencedFrames({ templateId: "t", outcome: "SKIP", durationMs: 0 }),
    ).toEqual([]);
  });
  it("returns the frames named by failed or blocked assertions, in transcript order", () => {
    const frames = [frame(0), frame(1), frame(2)];
    expect(referencedFrames(result(frames, [2, 0])).map((f) => f.seq)).toEqual([
      0, 2,
    ]);
    expect(
      referencedFrames(result(frames, [1], "blocked")).map((f) => f.seq),
    ).toEqual([1]);
  });
  it("ignores references of assertions that passed or were skipped, and unknown seqs", () => {
    const frames = [frame(0), frame(1)];
    expect(referencedFrames(result(frames, [0], "passed"))).toEqual([]);
    expect(referencedFrames(result(frames, [0], "skipped"))).toEqual([]);
    expect(referencedFrames(result(frames, [99]))).toEqual([]);
  });
});

describe("framesAroundFailure", () => {
  const many = Array.from({ length: 30 }, (_, i) => frame(i));
  it("is empty without a transcript", () => {
    expect(framesAroundFailure(result([], undefined))).toEqual([]);
  });
  it("centres a window of `count` frames on the first referenced frame and marks it", () => {
    const out = framesAroundFailure(result(many, [15, 20]));
    expect(out.map((o) => o.frame.seq)).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
    expect(out.filter((o) => o.referenced).map((o) => o.frame.seq)).toEqual([
      15,
    ]);
  });
  it("shows the last frames when no assertion points at one", () => {
    const out = framesAroundFailure(result(many, undefined));
    expect(out.map((o) => o.frame.seq)).toEqual(
      many.slice(20).map((f) => f.seq),
    );
    expect(out.some((o) => o.referenced)).toBe(false);
  });
  it("clamps the window at the start and the end of the transcript", () => {
    expect(framesAroundFailure(result(many, [0]))[0]?.frame.seq).toBe(0);
    const end = framesAroundFailure(result(many, [29]));
    expect(end.at(-1)?.frame.seq).toBe(29);
    expect(end).toHaveLength(10);
  });
  it("returns the whole transcript when it is shorter than the window, and honours a custom count", () => {
    expect(framesAroundFailure(result(many.slice(0, 3), [1]))).toHaveLength(3);
    expect(framesAroundFailure(result(many, [15]), 4)).toHaveLength(4);
  });
});
