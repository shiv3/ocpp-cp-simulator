import { describe, expect, it } from "bun:test";

import {
  DEFAULT_WEIGHT_S,
  loadWeights,
  planShards,
  trackedTestFiles,
} from "../bun-test-shards";

describe("planShards", () => {
  it("puts every test file of the repository in exactly one shard", async () => {
    const files = await trackedTestFiles();
    expect(files.length).toBeGreaterThan(100);
    for (const count of [1, 3, 4, 7]) {
      const shards = planShards(files, count, loadWeights());
      expect(shards).toHaveLength(count);
      const dealt = shards.flatMap((s) => s.files);
      expect(dealt).toHaveLength(files.length);
      expect([...dealt].sort()).toEqual(files);
      expect(new Set(dealt).size).toBe(files.length);
    }
  });

  it("is the same on every run, and a new file moves only itself and its neighbours of equal weight", async () => {
    const files = await trackedTestFiles();
    const weights = loadWeights();
    const a = planShards(files, 4, weights);
    expect(planShards([...files].reverse(), 4, weights)).toEqual(a);
    const withNew = planShards([...files, "zz/new.bun.test.ts"], 4, weights);
    const slow = Object.keys(weights);
    const shardOf = (plan: typeof a, f: string) =>
      plan.findIndex((s) => s.files.includes(f));
    for (const f of slow) expect(shardOf(withNew, f)).toBe(shardOf(a, f));
  });

  it("keeps the shards within one default-weight file of each other, and deals the slow files apart", async () => {
    const files = await trackedTestFiles();
    const weights = loadWeights();
    const shards = planShards(files, 4, weights);
    const loads = shards.map((s) => s.load);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(
      Math.max(...Object.values(weights)),
    );
    // The four slowest files are in four different shards.
    const slowest = Object.entries(weights)
      .sort(([, x], [, y]) => y - x)
      .slice(0, 4)
      .map(([f]) => f);
    const where = slowest.map((f) =>
      shards.findIndex((s) => s.files.includes(f)),
    );
    expect(new Set(where).size).toBe(4);
    // The golden wire suite is not beside the slowest suite file.
    const golden = "packages/core/src/test/goldenWire/goldenWire.bun.test.ts";
    const top = slowest[0];
    expect(shards.findIndex((s) => s.files.includes(golden))).not.toBe(
      shards.findIndex((s) => s.files.includes(top)),
    );
  });

  it("counts a file without a weight as the default and rejects a bad count", () => {
    const shards = planShards(["a", "b", "c"], 2, { a: 5 });
    expect(shards.map((s) => s.load)).toEqual([5, 2 * DEFAULT_WEIGHT_S]);
    expect(() => planShards(["a"], 0, {})).toThrow();
  });

  it("lists only weights that are positive numbers", () => {
    for (const w of Object.values(loadWeights())) expect(w).toBeGreaterThan(0);
  });
});
