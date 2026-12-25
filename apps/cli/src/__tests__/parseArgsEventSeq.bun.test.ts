import { describe, expect, test } from "bun:test";
import { parseArgs } from "../cli/parseArgs";

const argv = (...a: string[]) => ["bun", "main.ts", "--daemon", ...a];

describe("--event-seq", () => {
  test("is off unless given", () => {
    expect(parseArgs(argv()).eventSeq).toBe(false);
  });
  test("turns the daemon option on", () => {
    expect(parseArgs(argv("--event-seq")).eventSeq).toBe(true);
  });
});
