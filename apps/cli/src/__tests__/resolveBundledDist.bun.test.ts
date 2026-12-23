import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cliModuleDir, resolveBundledDist } from "../bundledDist";

const root = mkdtempSync(join(tmpdir(), "bundled-dist-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function distWithIndex(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), "<html></html>");
  return dir;
}

describe("resolveBundledDist", () => {
  it("an explicit directory with index.html is the answer, and the only path searched", () => {
    const dir = distWithIndex("explicit");
    expect(resolveBundledDist(dir)).toEqual({ dir, searched: [dir] });
  });

  it("an explicit directory without index.html fails instead of falling back", () => {
    const empty = join(root, "empty");
    mkdirSync(empty);
    expect(resolveBundledDist(empty)).toEqual({ dir: null, searched: [empty] });
  });

  it("an explicit directory that does not exist fails and names the resolved path", () => {
    const missing = join(root, "nope");
    expect(resolveBundledDist(missing)).toEqual({
      dir: null,
      searched: [missing],
    });
  });

  it("an explicit relative path is resolved against the working directory", () => {
    const found = resolveBundledDist("./definitely-not-here-xyz");
    expect(found.dir).toBeNull();
    expect(found.searched).toEqual([resolve("./definitely-not-here-xyz")]);
  });

  it("an index.html that is a directory does not count", () => {
    const dir = join(root, "fake");
    mkdirSync(join(dir, "index.html"), { recursive: true });
    expect(resolveBundledDist(dir).dir).toBeNull();
  });

  it("an empty explicit value is no explicit value", () => {
    const found = resolveBundledDist("");
    expect(found.searched.length).toBeGreaterThan(1);
    expect(resolveBundledDist(null).searched).toEqual(found.searched);
  });

  it("without an explicit path it searches several places, each once, as absolute paths", () => {
    const { searched, dir } = resolveBundledDist();
    if (dir === null) expect(searched.length).toBeGreaterThanOrEqual(4);
    expect(new Set(searched).size).toBe(searched.length);
    for (const p of searched) expect(p.startsWith("/")).toBe(true);
    expect(searched[0]).toBe(resolve(cliModuleDir(), "../dist"));
    expect(searched[1]).toBe(resolve(cliModuleDir(), "../../../dist"));
  });
});

describe("cliModuleDir", () => {
  it("is the directory of the CLI sources", () => {
    expect(cliModuleDir()).toBe(resolve(import.meta.dir, ".."));
  });
});
