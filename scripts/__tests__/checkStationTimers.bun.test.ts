import { describe, expect, it } from "bun:test";

import {
  EXEMPTIONS,
  evaluate,
  scanSource,
  scanTree,
  type Call,
} from "../check-station-timers";

describe("scanSource", () => {
  it("finds timers armed on any clock, and not the global ones or the clears", () => {
    const calls = scanSource(
      "x.ts",
      `
        this.clock.setTimeout(f, 1);
        this.host.clock().setInterval(f, 1);
        clock.clearTimeout(t);
        setTimeout(f, 1);
        globalThis.setTimeout(f, 1);
        timers.arm("heartbeat", 1);
      `,
    );
    expect(calls).toEqual([
      { kind: "setTimeout", line: 2 },
      { kind: "setInterval", line: 3 },
    ]);
  });
});

describe("evaluate", () => {
  const call = (line = 1): Call => ({ kind: "setTimeout", line });
  const exemption = (count: number) => ({
    file: "a.ts",
    count,
    reason: "test",
  });

  it("fails on a file with no exemption, or with more calls than it allows", () => {
    expect(evaluate(new Map([["b.ts", [call(7)]]]), []).violations).toEqual([
      { file: "b.ts", lines: [7], allowed: 0 },
    ]);
    expect(
      evaluate(new Map([["a.ts", [call(1), call(2)]]]), [exemption(1)])
        .violations,
    ).toHaveLength(1);
  });

  it("fails on a stale exemption, so the list only shrinks", () => {
    expect(evaluate(new Map(), [exemption(2)]).stale).toHaveLength(1);
  });
});

describe("the repository", () => {
  it("arms no clock timer beyond the exemption list", () => {
    const report = evaluate(scanTree(), EXEMPTIONS);
    expect(report.violations).toEqual([]);
    expect(report.stale).toEqual([]);
  });
});
