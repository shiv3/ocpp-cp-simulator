// scripts/bun-test-shards.ts
//
// The plan for the CI `bun` shards: which `*.bun.test.ts(x)` file runs in which
// shard. Every file is in exactly one shard.
//
// The files are dealt by weight, slowest first, each to the shard with the least
// load so far (longest processing time first). The weight of a file is its time
// in seconds in scripts/bun-test-weights.json, the real duration read from the
// log of a CI run (the span between the file's group line and the next one,
// coverage on); a file that is not listed counts DEFAULT_WEIGHT_S, about what the unlisted
// files cost on average. Only the slow files are listed, so a new test file
// needs no entry: it is dealt like the other small ones, and it cannot land
// beside the slowest files by the luck of its name (the old deal was round
// robin over the sorted names).
//
// To refresh the weights, take the durations from a recent run of the `bun`
// job and keep the files of 10 s or more. A stale entry (a file that no longer
// exists) is ignored.
//
//   bun scripts/bun-test-shards.ts INDEX COUNT   # prints the files of one shard
//   bun scripts/bun-test-shards.ts --plan COUNT  # prints every shard with its load

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_WEIGHT_S = 1;

export const REPO_ROOT = join(fileURLToPath(import.meta.url), "..", "..");

export function loadWeights(): Record<string, number> {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, "scripts", "bun-test-weights.json"), "utf8"),
  ) as Record<string, number>;
}

export interface Shard {
  files: string[];
  load: number;
}

/** Deal `files` into `count` shards by weight. Pure and deterministic: the same
 *  files and weights give the same shards. */
export function planShards(
  files: readonly string[],
  count: number,
  weights: Readonly<Record<string, number>>,
): Shard[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`shard count must be a positive integer, got ${count}`);
  }
  const weightOf = (f: string): number => weights[f] ?? DEFAULT_WEIGHT_S;
  const shards: Shard[] = Array.from({ length: count }, () => ({
    files: [],
    load: 0,
  }));
  const order = [...new Set(files)].sort(
    (a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const file of order) {
    let target = shards[0];
    for (const shard of shards) if (shard.load < target.load) target = shard;
    target.files.push(file);
    target.load += weightOf(file);
  }
  for (const shard of shards) shard.files.sort();
  return shards;
}

export async function trackedTestFiles(): Promise<string[]> {
  const proc = Bun.spawn(["git", "ls-files", "*bun.test.ts", "*bun.test.tsx"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out.split("\n").filter(Boolean).sort();
}

if (import.meta.main) {
  const [a, b] = process.argv.slice(2);
  const plan = a === "--plan";
  const count = Number(plan ? b : (b ?? a));
  const shards = planShards(await trackedTestFiles(), count, loadWeights());
  if (plan) {
    shards.forEach((s, i) =>
      console.log(`shard ${i}: ${s.files.length} files, ${s.load} s`),
    );
  } else {
    const index = Number(a);
    if (!Number.isInteger(index) || index < 0 || index >= shards.length) {
      console.error(`usage: bun-test-shards.ts INDEX COUNT | --plan COUNT`);
      process.exit(2);
    }
    for (const f of shards[index].files) console.log(`./${f}`);
  }
}
