import { describe, expect, it } from "bun:test";
import { formatResultLine, formatSummary } from "../format";
import { escapeControl } from "../terminal";
import type { SuiteResult, TemplateResult } from "../runSuite";
import { failed, run } from "./fakeDriver";

const hostile =
  "x\u001b[31m red \u001b]0;title\u0007\nPASS  cert16-fake  (0.0 s)\n::error::pwned\r\u0000";

describe("terminal output of CSMS text", () => {
  it("escapes control characters and line breaks", () => {
    const out = escapeControl(hostile);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(out).toContain("\\x1b[31m");
    expect(out).toContain("\\n::error::pwned");
  });

  it("a result line cannot forge another line or start with a workflow command", () => {
    const result: TemplateResult = {
      templateId: "cert16-x",
      outcome: "FAIL",
      reason: hostile,
      durationMs: 1,
      run: run("FAIL", { assertions: [failed("a1", hostile)] }),
    };
    const lines = formatResultLine(result).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0].startsWith("FAIL  cert16-x")).toBe(true);
    expect(lines[1].startsWith("      - a1")).toBe(true);
  });

  it("the summary and the setup error are escaped too", () => {
    const summary: SuiteResult = {
      version: "OCPP-1.6J",
      csms: "wss://c/x\n::error::a",
      summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
      results: [],
      setupError: hostile,
    };
    const lines = formatSummary(summary).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1].startsWith("Setup error: ")).toBe(true);
  });
});
