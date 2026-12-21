import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toJunit } from "../../packages/suite/src/junit";
import type { SuiteResult } from "../../packages/suite/src/runSuite";
import {
  differences,
  outcomesOfJunit,
  parseExpected,
} from "../check-suite-expected";

const result: SuiteResult = {
  version: "OCPP-1.6J",
  csms: "ws://x/ocpp",
  summary: { pass: 1, fail: 1, warn: 1, skip: 1 },
  results: [
    { templateId: "a", outcome: "PASS", durationMs: 1 },
    { templateId: "b", outcome: "FAIL", reason: "no", durationMs: 1 },
    { templateId: "c", outcome: "WARN", reason: "w", durationMs: 1 },
    { templateId: "d", outcome: "SKIP", reason: "s", durationMs: 0 },
  ],
};

describe("check-suite-expected (#1164)", () => {
  it("reads the outcomes the suite's own JUnit writer makes", () => {
    const got = outcomesOfJunit(toJunit(result));
    expect([...got]).toEqual([
      ["a", "PASS"],
      ["b", "FAIL"],
      ["c", "WARN"],
      ["d", "SKIP"],
    ]);
  });
  it("no difference is no output, and every kind of change is named", () => {
    const actual = outcomesOfJunit(toJunit(result));
    expect(
      differences(actual, parseExpected("a PASS\nb FAIL\nc WARN\nd SKIP\n")),
    ).toEqual([]);
    const diffs = differences(
      actual,
      parseExpected("a FAIL\nb PASS\nc WARN\ne PASS\n"),
    );
    expect(diffs).toEqual([
      "a: expected FAIL, got PASS",
      "b: expected PASS, got FAIL",
      "e: expected PASS, not in the report",
      "d: SKIP, not in the expected list",
    ]);
  });
  it("a setup error in the report is a difference", () => {
    const failed = { ...result, setupError: "boom" };
    expect(outcomesOfJunit(toJunit(failed)).get("suite setup")).toBe("ERROR");
  });
  it("the expected files are well formed and cover the default sets", () => {
    for (const v of ["1.6", "2.0.1"]) {
      const text = readFileSync(
        join(import.meta.dir, "..", "..", "e2e", "suite", `expected-${v}.txt`),
        "utf8",
      );
      const map = parseExpected(text);
      expect(map.size).toBeGreaterThan(20);
      expect(
        [...map.keys()].every((k) =>
          k.startsWith(v === "1.6" ? "cert16-" : "cert201-"),
        ),
      ).toBe(true);
    }
  });
  it("a malformed line is refused", () => {
    expect(() => parseExpected("a MAYBE")).toThrow();
    expect(() => parseExpected("a PASS\na FAIL")).toThrow();
  });
});
