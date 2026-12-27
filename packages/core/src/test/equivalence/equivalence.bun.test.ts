import path from "node:path";
import { expect, test } from "bun:test";
import { VERSIONS, writtenCases } from "./cases";
import { mixedCase } from "./mixedCases";
import { firstDifference, firstDifferenceBeyond } from "./compare";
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

// Work, not time: a clock that computes less is what makes a large fleet fast,
// and a count is the same on every machine. An hour of charging has 60 samples
// and 12 heartbeats; the seconds in between fire nothing.
for (const version of VERSIONS) {
  test(`${version}: an hour of charging does not fire a timer each second`, async () => {
    const session = writtenCases(version).find(
      (c) => c.durationMs >= 3_600_000,
    );
    const fired = async (listening: "session" | "everything") => {
      let timers = 0;
      await runCase(engine, session!, {
        pace: { kind: "stepped", stepMs: 60_000 },
        listening,
        onFired: (n) => (timers += n),
      });
      return timers;
    };
    expect(await fired("session")).toBeLessThan(300);
    // Somebody follows every change: one timer a second, not two.
    expect(await fired("everything")).toBeLessThan(4_200);
  });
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

test("a tolerance allows quantities and instants to differ, and nothing else", () => {
  const tolerance = { ms: 1_000, amount: 5, share: 0.01 };
  const entry = (at: number, wh: number, status = "Charging") =>
    `${at} sent {"timestamp":"${new Date(at).toISOString()}","status":"${status}","wh":${wh}}`;
  const near = (a: string[], b: string[]) =>
    firstDifferenceBeyond(tolerance, a, b) === null;
  expect(near([entry(5_000, 100)], [entry(5_900, 104)])).toBe(true);
  expect(near([entry(5_000, 10_000)], [entry(5_000, 10_090)])).toBe(true);
  expect(near([entry(5_000, 100)], [entry(5_000, 106)])).toBe(false);
  expect(near([entry(5_000, 100)], [entry(6_001, 100)])).toBe(false);
  expect(near([entry(5_000, 1)], [entry(5_000, 1, "Faulted")])).toBe(false);
  expect(near([], [entry(5_000, 1)])).toBe(false);
  // Two entries of different kinds may change places.
  const pair = [entry(5_000, 1), entry(5_010, 1, "Faulted")];
  expect(near(pair, [...pair].reverse())).toBe(true);
});
