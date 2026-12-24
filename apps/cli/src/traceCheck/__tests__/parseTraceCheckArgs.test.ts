import { describe, expect, it } from "vitest";
import { parseTraceCheckArgs } from "../parseTraceCheckArgs";

describe("parseTraceCheckArgs", () => {
  it("takes a file, --json and the numeric options", () => {
    const r = parseTraceCheckArgs([
      "t.jsonl",
      "--json",
      "--battery-capacity-wh",
      "60000",
      "--max-power-w",
      "11000",
      "--only",
      "energy.integral,limit.power",
    ]);
    expect(r).toEqual({
      ok: true,
      args: {
        file: "t.jsonl",
        json: true,
        maxShown: 20,
        options: {
          batteryCapacityWh: 60000,
          maxPowerW: 11000,
          only: ["energy.integral", "limit.power"],
        },
      },
    });
  });

  it("reads - as stdin", () => {
    expect(parseTraceCheckArgs(["-"])).toMatchObject({
      ok: true,
      args: { file: "-" },
    });
  });

  it.each([
    [[], "a trace file is required"],
    [["t", "--only", "energy.nope"], "unknown invariant energy.nope"],
    [["t", "--max-power-w"], "--max-power-w must be a number"],
    [["t", "--max-power-w", "-5"], "--max-power-w must be a number"],
    [["t", "--ocpp-version", "3"], "--ocpp-version must be"],
    [["t", "--frobnicate"], "unknown option --frobnicate"],
    [["a", "b"], "unexpected argument b"],
  ])("refuses %j", (argv, message) => {
    const r = parseTraceCheckArgs(argv);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(message);
  });

  it("answers --help with the usage", () => {
    const r = parseTraceCheckArgs(["--help"]);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.message.startsWith("Usage: ocpp-cp-sim trace check")).toBe(true);
  });
});
