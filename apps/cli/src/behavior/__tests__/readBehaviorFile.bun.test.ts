import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadBehaviorFiles } from "../loadBehaviorFile";
import { readBehaviorFile } from "../readBehaviorFile";

const dir = mkdtempSync(path.join(tmpdir(), "read-behavior-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(name: string, text: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return file;
}

const behaviorText = (id: string): string =>
  `export default { api: 1, id: ${JSON.stringify(id)}, on: {} };\n`;

function leftovers(): string[] {
  return readdirSync(tmpdir()).filter((n) => n.startsWith("ocpp-behavior-"));
}

describe("readBehaviorFile", () => {
  test("returns the behavior and a sha256 hash of the bundle", async () => {
    const file = write("one.mjs", behaviorText("one"));
    const read = await readBehaviorFile(file);
    expect(read.behaviors.map((b) => b.id)).toEqual(["one"]);
    expect(read.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(read.unchanged).toBeUndefined();
  });

  test("an array default export gives several behaviors", async () => {
    const file = write(
      "many.mjs",
      `export default [{ api: 1, id: "a", on: {} }, { api: 1, id: "b", on: {} }];\n`,
    );
    const read = await readBehaviorFile(file);
    expect(read.behaviors.map((b) => b.id)).toEqual(["a", "b"]);
  });

  test("two reads of an unchanged file give the same hash", async () => {
    const file = write("same.mjs", behaviorText("same"));
    const a = await readBehaviorFile(file);
    const b = await readBehaviorFile(file);
    expect(b.hash).toBe(a.hash);
  });

  test("a matching previousHash skips running the module", async () => {
    const file = write("skip.mjs", behaviorText("skip"));
    const first = await readBehaviorFile(file);
    const again = await readBehaviorFile(file, { previousHash: first.hash });
    expect(again).toEqual({
      behaviors: [],
      unchanged: true,
      hash: first.hash,
    });
  });

  test("an edited file has another hash and is read again", async () => {
    const file = write("edit.mjs", behaviorText("v1"));
    const first = await readBehaviorFile(file);
    writeFileSync(file, behaviorText("v2"));
    const second = await readBehaviorFile(file, { previousHash: first.hash });
    expect(second.hash).not.toBe(first.hash);
    expect(second.unchanged).toBeUndefined();
    expect(second.behaviors.map((b) => b.id)).toEqual(["v2"]);
  });

  test("a file that is not there names the file", async () => {
    const file = path.join(dir, "missing.mjs");
    await expect(readBehaviorFile(file)).rejects.toThrow(
      `Cannot load behavior ${file}`,
    );
  });

  test("a default export that is no behavior is refused", async () => {
    const file = write("bad.mjs", `export default { id: "x" };\n`);
    await expect(readBehaviorFile(file)).rejects.toThrow(
      /default export must be a behavior/,
    );
  });

  test("no default export is refused", async () => {
    const file = write("none.mjs", `export const x = 1;\n`);
    await expect(readBehaviorFile(file)).rejects.toThrow(
      /default export must be a behavior/,
    );
  });

  test("a throwing top level rejects", async () => {
    const file = write("boom.mjs", `throw new Error("boom at load");\n`);
    await expect(readBehaviorFile(file)).rejects.toThrow("boom at load");
  });

  test("a top level that never settles fails after timeoutMs", async () => {
    const file = write(
      "hang.mjs",
      `await new Promise(() => {});\nexport default { api: 1, id: "h", on: {} };\n`,
    );
    await expect(readBehaviorFile(file, { timeoutMs: 100 })).rejects.toThrow(
      /did not finish in time/,
    );
  });

  test("the temporary bundle directory is removed after success and failure", async () => {
    const before = leftovers().length;
    await readBehaviorFile(write("clean.mjs", behaviorText("clean")));
    await readBehaviorFile(
      write("clean-bad.mjs", `throw new Error("x");\n`),
    ).catch(() => undefined);
    expect(leftovers().length).toBeLessThanOrEqual(before);
  });
});

describe("loadBehaviorFiles", () => {
  test("concatenates the behaviors of the files in order", async () => {
    const a = write("la.mjs", behaviorText("la"));
    const b = write("lb.mjs", behaviorText("lb"));
    const all = await loadBehaviorFiles([a, b]);
    expect(all.map((x) => x.id)).toEqual(["la", "lb"]);
  });

  test("no files gives no behaviors", async () => {
    expect(await loadBehaviorFiles([])).toEqual([]);
  });

  test("the same id in two files is refused", async () => {
    const a = write("da.mjs", behaviorText("dup"));
    const b = write("db.mjs", behaviorText("dup"));
    await expect(loadBehaviorFiles([a, b])).rejects.toThrow(
      'Behavior id "dup" is loaded twice',
    );
  });
});
