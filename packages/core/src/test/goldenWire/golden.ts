import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { normalizeFrames } from "./normalize";
import { Rig } from "./rig";
import type { GoldenCase } from "./cases";

export const FIXTURE_DIR = join(import.meta.dir, "fixtures");

const CASE_DEADLINE_MS = 75_000;

/** Run one case and return the normalized transcript. */
export async function recordCase(c: GoldenCase): Promise<string[]> {
  // Below the 90 s test timeout of goldenWire.bun.test.ts, so a stuck case
  // reports "never settled" and still reaches the finally below.
  const rig = await Rig.create({
    version: c.version,
    ...c.options,
    deadlineMs: CASE_DEADLINE_MS,
  });
  try {
    await c.run(rig);
    await rig.csms.settle(400);
    // Station core, M2: the facts project to the stored status on every frame.
    if (rig.factMismatches.length > 0) {
      throw new Error(
        `${rig.factMismatches.length} place(s) where the connector facts disagree with the status, first: ${JSON.stringify(rig.factMismatches[0])}`,
      );
    }
    return normalizeFrames(rig.csms.frames, { strict: c.strict === true });
  } finally {
    await rig.dispose();
  }
}

export function fixturePath(name: string): string {
  return join(FIXTURE_DIR, `${name}.jsonl`);
}

export function readFixture(name: string): string[] | null {
  const path = fixturePath(name);
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf8").trimEnd().split("\n");
}

/**
 * Fixtures are the regression oracle. They are written only when missing and
 * only with GOLDEN_RECORD=1; an existing fixture is never overwritten, so a
 * changed transcript is a failure to look at, not a file to regenerate.
 */
export function recordMissingFixture(name: string, lines: string[]): boolean {
  if (process.env.GOLDEN_RECORD !== "1") return false;
  if (existsSync(fixturePath(name))) return false;
  mkdirSync(FIXTURE_DIR, { recursive: true });
  writeFileSync(fixturePath(name), lines.join("\n") + "\n");
  return true;
}

/** Names of the fixture files on disk (without the extension). */
export function fixtureNames(): string[] {
  return readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => f.slice(0, -".jsonl".length))
    .sort();
}
