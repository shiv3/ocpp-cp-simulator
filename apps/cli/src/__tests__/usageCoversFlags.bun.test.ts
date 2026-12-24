import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { printUsage } from "../cli/usage";

const cliDir = path.resolve(import.meta.dir, "../cli");

let usage = "";
const realWrite = process.stderr.write.bind(process.stderr);
beforeEach(() => {
  usage = "";
  process.stderr.write = ((chunk: unknown) => {
    usage += String(chunk);
    return true;
  }) as never;
  printUsage();
  process.stderr.write = realWrite as never;
});
afterEach(() => {
  process.stderr.write = realWrite as never;
});

/** Every `case "--flag"` the argument parser dispatches on. */
function parsedFlags(): string[] {
  const files = [
    path.join(cliDir, "parseArgs.ts"),
    ...readdirSync(path.join(cliDir, "flags"))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => path.join(cliDir, "flags", f)),
  ];
  const found = new Set<string>();
  for (const file of files) {
    for (const m of readFileSync(file, "utf8").matchAll(
      /case "(--[a-z0-9-]+)"/g,
    )) {
      found.add(m[1]);
    }
  }
  return [...found].sort();
}

describe("the usage text", () => {
  test("is printed on stderr and names the program", () => {
    expect(usage).toContain("Usage: ocpp-cp-sim");
  });

  test("lists the three kinds of mode", () => {
    expect(usage).toContain("Local modes");
    expect(usage).toContain("Server modes");
    expect(usage).toContain("Client modes");
  });

  test("the flag scan finds a plausible number of flags", () => {
    expect(parsedFlags().length).toBeGreaterThan(80);
  });

  test("documents every flag the argument parser accepts", () => {
    const missing = parsedFlags().filter((flag) => {
      const pattern = new RegExp(`${flag}(?![a-z0-9-])`);
      return !pattern.test(usage);
    });
    expect(missing).toEqual([]);
  });

  test("mentions the subcommands that have no leading dashes", () => {
    for (const sub of [
      "analyze",
      "behavior build",
      "cp probe",
      "cp snapshot export",
      "export-k6",
    ]) {
      expect(usage).toContain(sub);
    }
  });
});
