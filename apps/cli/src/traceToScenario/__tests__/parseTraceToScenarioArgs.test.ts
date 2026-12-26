import { describe, expect, it } from "vitest";
import { parseTraceToScenarioArgs } from "../parseTraceToScenarioArgs";

describe("parseTraceToScenarioArgs", () => {
  it("reads the file and every option", () => {
    const r = parseTraceToScenarioArgs([
      "t.jsonl",
      "--cp-id",
      "CP1",
      "--connector",
      "2",
      "--max-gap",
      "30",
      "-o",
      "out.json",
      "--json",
    ]);
    expect(r).toEqual({
      ok: true,
      args: {
        file: "t.jsonl",
        cpId: "CP1",
        connectorId: 2,
        maxGapSeconds: 30,
        output: "out.json",
        json: true,
      },
    });
    expect(parseTraceToScenarioArgs(["-"])).toEqual({
      ok: true,
      args: { file: "-", json: false },
    });
  });

  it("rejects bad input", () => {
    const msg = (argv: string[]) => {
      const r = parseTraceToScenarioArgs(argv);
      return r.ok ? "" : r.message;
    };
    expect(msg([])).toContain("trace file is required");
    expect(msg(["t", "--connector", "0"])).toContain("--connector");
    expect(msg(["t", "--max-gap", "-1"])).toContain("--max-gap");
    expect(msg(["t", "--output"])).toContain("--output");
    expect(msg(["t", "--nope"])).toContain("unknown option");
    expect(msg(["t", "u"])).toContain("unexpected argument");
    expect(msg(["--help"])).toMatch(/^Usage:/);
  });
});
