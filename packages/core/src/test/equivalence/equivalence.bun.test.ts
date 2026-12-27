import path from "node:path";
import { expect, test } from "bun:test";
import { mixedCase, VERSIONS, writtenCases } from "./cases";
import { firstDifference } from "./compare";
import { loadEngine } from "./engine";
import { runCase } from "./runCase";

// How time is moved must not show in what a station does: one long step, short
// steps that end between two timers and a scaled clock give the same frames,
// events and state. The comparison with another commit's engine is
// scripts/compare-engines.ts; this keeps its cases running and deterministic.
const engine = await loadEngine(path.join(import.meta.dir, "../../../../.."));

for (const version of VERSIONS) {
  test(`${version}: the pace of time does not show in the record`, async () => {
    const mixes = Array.from({ length: 30 }, (_, i) => mixedCase(i + 1));
    const cases = [
      ...writtenCases(version),
      ...mixes.filter((c) => c.version === version).slice(0, 4),
    ];
    for (const c of cases) {
      const run = (pace: Parameters<typeof runCase>[2]["pace"]) =>
        runCase(engine, c, { pace, listening: "session" });
      const once = await run({ kind: "stepped", stepMs: 3_600_000 });
      const short = await run({ kind: "stepped", stepMs: 7_300 });
      const scaled = await run({ kind: "scaled", scale: 64 });
      expect({ case: c.name, at: firstDifference(once, short) }).toEqual({
        case: c.name,
        at: null,
      });
      expect({ case: c.name, at: firstDifference(once, scaled) }).toEqual({
        case: c.name,
        at: null,
      });
      expect(once.some((line) => line.includes(" sent "))).toBe(true);
    }
  }, 60_000);
}

test("the first difference is found, a missing entry included", () => {
  expect(firstDifference(["a", "b"], ["a", "b"])).toBeNull();
  expect(firstDifference(["a", "b"], ["a", "c"])).toEqual({
    index: 1,
    a: "b",
    b: "c",
  });
  expect(firstDifference(["a"], ["a", "b"])?.index).toBe(1);
});
