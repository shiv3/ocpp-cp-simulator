import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildBehaviorFile } from "../buildBehavior";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A behavior file in a directory with no node_modules, outside the repository. */
function outsideFile(source: string): string {
  dir = mkdtempSync(path.join(tmpdir(), "behavior-outside-"));
  const file = path.join(dir, "mine.ts");
  writeFileSync(file, source);
  return file;
}

describe("behavior build for a file outside the simulator's tree", () => {
  it("resolves the contract types from the CLI", async () => {
    const file =
      outsideFile(`import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
export const behavior: Behavior = { api: 1, id: "outside", onCall: {} };
export default behavior;
`);
    const result = await buildBehaviorFile(file);
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(readFileSync(result.outFile!, "utf8")).toContain("outside");
  });

  it("still reports a real type error in that file", async () => {
    const file =
      outsideFile(`import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
export const behavior: Behavior = { api: 1, id: 7 };
export default behavior;
`);
    const result = await buildBehaviorFile(file);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/TS2322/);
    expect(result.problems.join("\n")).not.toMatch(/TS2307/);
  });
});
