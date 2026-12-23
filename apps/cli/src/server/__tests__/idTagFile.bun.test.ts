import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_ID_TAG_LENGTH,
  MAX_ID_TAGS,
  parseIdTagsFile,
  readIdTagsFile,
} from "../idTagFile";

const dir = mkdtempSync(join(tmpdir(), "idtag-file-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("parseIdTagsFile", () => {
  it("returns the tags of a JSON array of non-empty strings, in order", () => {
    expect(parseIdTagsFile("f.json", '["B","A","C"]')).toEqual(["B", "A", "C"]);
  });

  it.each([
    ["not JSON", "{nope", "is not valid JSON"],
    ["an object", '{"a":1}', "must hold a JSON array of non-empty strings"],
    ["a string", '"A"', "must hold a JSON array of non-empty strings"],
    ["null", "null", "must hold a JSON array of non-empty strings"],
    [
      "a number inside",
      '["A", 5]',
      "must hold a JSON array of non-empty strings",
    ],
    [
      "an empty string inside",
      '["A", ""]',
      "must hold a JSON array of non-empty strings",
    ],
    [
      "a nested array",
      '[["A"]]',
      "must hold a JSON array of non-empty strings",
    ],
    ["an empty array", "[]", "holds no tags"],
    ["an empty file", "", "is not valid JSON"],
  ])("refuses %s", (_name, raw, message) => {
    expect(() => parseIdTagsFile("f.json", raw)).toThrow(message);
  });

  it("names the file in every refusal", () => {
    expect(() => parseIdTagsFile("/etc/tags.json", "[]")).toThrow(
      'idTagPool.file "/etc/tags.json"',
    );
  });

  it("allows a tag of exactly the identifier limit and refuses one character more", () => {
    const ok = "x".repeat(MAX_ID_TAG_LENGTH);
    expect(parseIdTagsFile("f", JSON.stringify([ok]))).toEqual([ok]);
    expect(() => parseIdTagsFile("f", JSON.stringify([`${ok}x`]))).toThrow(
      `longer than ${MAX_ID_TAG_LENGTH} characters`,
    );
  });

  it("allows exactly the maximum number of tags and refuses one more", () => {
    const tags = Array.from({ length: MAX_ID_TAGS }, (_, i) => `T${i}`);
    expect(parseIdTagsFile("f", JSON.stringify(tags))).toHaveLength(
      MAX_ID_TAGS,
    );
    expect(() =>
      parseIdTagsFile("f", JSON.stringify([...tags, "extra"])),
    ).toThrow(`more than ${MAX_ID_TAGS} tags`);
  });

  it("keeps duplicates (the pool decides what to do with them)", () => {
    expect(parseIdTagsFile("f", '["A","A"]')).toEqual(["A", "A"]);
  });
});

describe("readIdTagsFile", () => {
  it("reads and validates a file", () => {
    const path = join(dir, "ok.json");
    writeFileSync(path, '["T1","T2"]');
    expect(readIdTagsFile(path)).toEqual(["T1", "T2"]);
  });
  it("a missing file is an error that names the path and keeps the cause", () => {
    const path = join(dir, "missing.json");
    let caught: unknown;
    try {
      readIdTagsFile(path);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain(
      `idTagPool.file "${path}" could not be read`,
    );
    expect((caught as Error).cause).toBeInstanceOf(Error);
  });
  it("applies the same rules as the parser to the file's text", () => {
    const path = join(dir, "empty.json");
    writeFileSync(path, "[]");
    expect(() => readIdTagsFile(path)).toThrow("holds no tags");
  });
});
