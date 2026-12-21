// #1073: `bun run gen:ocpp` on a clean tree must leave packages/ocpp/src as it
// is, so a hand edit to a generated file (or a generator change that was not
// regenerated) fails here instead of at the next regeneration.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

const repo = path.resolve(import.meta.dir, "../..");
const committed = path.join(repo, "packages", "ocpp", "src");
// The generated schema imports are relative to the output directory, so the
// comparison tree sits beside src/ at the same depth.
const ocppPackage = path.join(repo, "packages", "ocpp");

function filesUnder(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory()
      ? filesUnder(full, base)
      : [path.relative(base, full)];
  });
}

test("gen:ocpp output equals packages/ocpp/src", () => {
  const out = mkdtempSync(path.join(ocppPackage, ".gen-check-"));
  try {
    const run = Bun.spawnSync(
      [process.execPath, "scripts/generate-ocpp.ts", "--out", out],
      { cwd: repo, stderr: "pipe", stdout: "pipe" },
    );
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);

    const generated = filesUnder(out).sort();
    expect(generated).toEqual(filesUnder(committed).sort());

    const differing = generated.filter(
      (file) =>
        readFileSync(path.join(out, file), "utf8") !==
        readFileSync(path.join(committed, file), "utf8"),
    );
    expect(differing).toEqual([]);
  } finally {
    rmSync(out, { force: true, recursive: true });
  }
}, 120_000);

test("--out without a directory is refused", () => {
  const run = Bun.spawnSync(
    [process.execPath, "scripts/generate-ocpp.ts", "--out"],
    {
      cwd: repo,
      stderr: "pipe",
      stdout: "pipe",
    },
  );
  expect(run.exitCode).not.toBe(0);
  expect(run.stderr.toString()).toContain("--out needs a directory");
});
