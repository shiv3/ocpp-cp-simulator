// #1073: `bun run gen:ocpp` on a clean tree must leave packages/ocpp/src as it
// is, so a hand edit to a generated file (or a generator change that was not
// regenerated) fails here instead of at the next regeneration.
import { expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

// #1074: `--check` regenerates beside the target and fails on any difference
// without touching it; CI runs it on packages/ocpp/src.
test("--check passes on the committed tree", () => {
  const run = Bun.spawnSync(
    [process.execPath, "scripts/generate-ocpp.ts", "--check"],
    { cwd: repo, stderr: "pipe", stdout: "pipe" },
  );
  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toContain("up to date");
}, 120_000);

test("--check names a stale, a missing and an extra file and changes nothing", () => {
  const copy = mkdtempSync(path.join(ocppPackage, ".gen-copy-"));
  try {
    cpSync(committed, copy, { recursive: true });
    const stale = path.join(copy, "v16", "actions.ts");
    writeFileSync(stale, `${readFileSync(stale, "utf8")}// edited\n`);
    rmSync(path.join(copy, "v21", "actions.ts"));
    writeFileSync(path.join(copy, "leftover.ts"), "export {};\n");
    const before = filesUnder(copy).sort();

    const run = Bun.spawnSync(
      [process.execPath, "scripts/generate-ocpp.ts", "--check", "--out", copy],
      { cwd: repo, stderr: "pipe", stdout: "pipe" },
    );
    expect(run.exitCode).toBe(1);
    const report = run.stderr.toString();
    expect(report).toContain("stale:   v16/actions.ts");
    expect(report).toContain("missing: v21/actions.ts");
    expect(report).toContain("extra:   leftover.ts");
    expect(filesUnder(copy).sort()).toEqual(before);
    expect(readFileSync(stale, "utf8")).toEndWith("// edited\n");
    // The temporary generation tree is gone.
    expect(
      readdirSync(ocppPackage).filter((name) => name.startsWith(".gen-check-")),
    ).toEqual([]);
  } finally {
    rmSync(copy, { force: true, recursive: true });
  }
}, 120_000);
