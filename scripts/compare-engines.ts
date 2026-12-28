// Runs the engine of this checkout against the engine of another one on the
// same cases and compares everything a CSMS or a listener sees, byte for byte
// (packages/core/src/test/equivalence). For a change that must not alter
// behaviour, such as a faster way to compute the same thing:
//
//   git worktree add --detach ../before origin/main
//   (cd ../before && bun install --frozen-lockfile)
//   bun scripts/compare-engines.ts --against ../before --mixes 200
//
//   --against <dir>  the other checkout, its dependencies installed
//   --mixes <n>      how many random mixes besides the written cases (100)
//   --from <seed>    seed of the first mix (1)
//   --only <text>    only the cases whose name contains this
//   --way <text>     only the ways of running whose name contains this
//
// Late timers are compared with a tolerance: the seconds of the register keep
// their grid while the timers of a real clock drift.
//
// Exits 1 at any difference and prints the first of each case.
import path from "node:path";
import {
  VERSIONS,
  writtenCases,
} from "../packages/core/src/test/equivalence/cases.ts";
import { mixedCase } from "../packages/core/src/test/equivalence/mixedCases.ts";
import {
  firstDifference,
  firstDifferenceBeyond,
} from "../packages/core/src/test/equivalence/compare.ts";
import { loadEngine } from "../packages/core/src/test/equivalence/engine.ts";
import {
  runCase,
  type RunOptions,
} from "../packages/core/src/test/equivalence/runCase.ts";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}

const against = arg("against", "");
if (!against) throw new Error("--against <dir> names the other checkout");
const from = Number(arg("from", "1"));
const only = arg("only", "");
const cases = [
  ...VERSIONS.flatMap(writtenCases),
  ...Array.from({ length: Number(arg("mixes", "100")) }, (_, i) =>
    mixedCase(from + i),
  ),
].filter((c) => c.name.includes(only));

const onlyWay = arg("way", "");
type Way = readonly [name: string, options: RunOptions];
const ALL_WAYS: readonly Way[] = [
  [
    "step 15 min",
    { pace: { kind: "stepped", stepMs: 900_000 }, listening: "session" },
  ],
  [
    "step 7.3 s",
    { pace: { kind: "stepped", stepMs: 7_300 }, listening: "session" },
  ],
  [
    "every event",
    { pace: { kind: "stepped", stepMs: 60_000 }, listening: "everything" },
  ],
  ["scale 64", { pace: { kind: "scaled", scale: 64 }, listening: "session" }],
  [
    "late timers",
    { pace: { kind: "late", maxLateMs: 12 }, listening: "session" },
  ],
];
const WAYS = ALL_WAYS.filter(([way]) => way.includes(onlyWay));

const before = await loadEngine(against);
const after = await loadEngine(path.join(import.meta.dir, ".."));
const short = (line: string | undefined): string =>
  line === undefined ? "(nothing)" : line.slice(0, 600);
let entries = 0;
let failed = 0;
for (const test of cases) {
  for (const [way, options] of WAYS) {
    const a = await runCase(before, test, options);
    const b = await runCase(after, test, options);
    entries += a.length;
    const d =
      options.pace.kind === "late"
        ? firstDifferenceBeyond({ ms: 1100, amount: 30, share: 0.01 }, a, b)
        : firstDifference(a, b);
    if (!d) continue;
    failed++;
    console.log(
      `DIFFERENT ${test.name}, ${way}, entry ${d.index}\n  before ${short(d.a)}\n  after  ${short(d.b)}`,
    );
  }
}
console.log(
  `${cases.length} cases, ${WAYS.length} ways each, ${entries} entries compared, ${failed} different`,
);
process.exit(failed === 0 ? 0 : 1);
