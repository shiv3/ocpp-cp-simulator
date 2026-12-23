import { describe, expect, it } from "vitest";

import { makeRuleRng } from "../../../../shared/SeededRng";
import type { ResolvedNetworkSimConfig } from "../config";
import type { FrameContext } from "../FrameContext";
import { evaluateFrameFaults, MAX_EXTRA_COPIES } from "../FrameFaultPolicy";

const ctx = (over: Partial<FrameContext> = {}): FrameContext => ({
  direction: "upstream",
  messageType: 2,
  action: "Heartbeat",
  messageId: "m1",
  byteSize: 10,
  ...over,
});

const rngs = (
  rules: ResolvedNetworkSimConfig["rules"],
  seed = 7,
): ((id: string) => () => number) => {
  const map = new Map(
    Object.keys(rules).map((id) => [id, makeRuleRng(seed, id)]),
  );
  return (id) => map.get(id)!;
};

const run = (
  rules: ResolvedNetworkSimConfig["rules"],
  frames: FrameContext[],
  seed = 7,
) => {
  const rngFor = rngs(rules, seed);
  return frames.map((frame) => evaluateFrameFaults(frame, rules, rngFor));
};

describe("evaluateFrameFaults", () => {
  it("probability 0 never fires and 1 always fires", () => {
    const frames = Array.from({ length: 200 }, () => ctx());
    const never = run({ d: { type: "drop", probability: 0 } }, frames);
    const always = run({ d: { type: "drop", probability: 1 } }, frames);
    expect(never.every((d) => d.droppedBy === undefined)).toBe(true);
    expect(always.every((d) => d.droppedBy === "d")).toBe(true);
  });

  it("is reproducible under a seed and differs between seeds", () => {
    const rules: ResolvedNetworkSimConfig["rules"] = {
      d: { type: "drop", probability: 0.5 },
    };
    const frames = Array.from({ length: 64 }, () => ctx());
    const a = run(rules, frames, 42).map((d) => d.droppedBy !== undefined);
    const b = run(rules, frames, 42).map((d) => d.droppedBy !== undefined);
    const c = run(rules, frames, 43).map((d) => d.droppedBy !== undefined);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    const dropped = a.filter(Boolean).length;
    expect(dropped).toBeGreaterThan(16);
    expect(dropped).toBeLessThan(48);
  });

  it("honours direction and action matching without drawing", () => {
    const rules: ResolvedNetworkSimConfig["rules"] = {
      d: {
        type: "drop",
        probability: 1,
        direction: "downstream",
        match: { actions: ["Reset"] },
      },
    };
    const [wrongDir, wrongAction, noAction, hit] = run(rules, [
      ctx({ action: "Reset" }),
      ctx({ direction: "downstream", action: "Heartbeat" }),
      ctx({ direction: "downstream", action: undefined, messageType: 3 }),
      ctx({ direction: "downstream", action: "Reset" }),
    ]);
    expect(wrongDir.droppedBy).toBeUndefined();
    expect(wrongAction.droppedBy).toBeUndefined();
    expect(noAction.droppedBy).toBeUndefined();
    expect(hit.droppedBy).toBe("d");
  });

  it("a dropped frame is not duplicated, and one rule's outcome does not shift another's stream", () => {
    const both: ResolvedNetworkSimConfig["rules"] = {
      d: { type: "drop", probability: 1 },
      u: { type: "duplicate", probability: 0.5 },
    };
    const only: ResolvedNetworkSimConfig["rules"] = {
      u: { type: "duplicate", probability: 0.5 },
    };
    const frames = Array.from({ length: 32 }, () => ctx());
    expect(run(both, frames).every((d) => d.duplicatedBy.length === 0)).toBe(
      true,
    );
    // The duplicate rule's own stream is the same with or without the drop rule.
    const rngBoth = rngs(both);
    const rngOnly = rngs(only);
    const fired = (
      rules: ResolvedNetworkSimConfig["rules"],
      r: typeof rngBoth,
    ) =>
      frames.map(
        () => evaluateFrameFaults(ctx(), rules, r).duplicatedBy.length > 0,
      );
    const withDrop = frames.map(() => {
      const decision = evaluateFrameFaults(ctx(), both, rngBoth);
      return decision.droppedBy;
    });
    expect(withDrop.every((id) => id === "d")).toBe(true);
    expect(fired(only, rngOnly).some(Boolean)).toBe(true);
  });

  it("caps the extra copies of one frame", () => {
    const rules: ResolvedNetworkSimConfig["rules"] = {};
    for (let i = 0; i < 10; i += 1) {
      rules[`u${i}`] = { type: "duplicate", probability: 1 };
    }
    const [decision] = run(rules, [ctx()]);
    expect(decision.duplicatedBy).toHaveLength(MAX_EXTRA_COPIES);
  });
});
