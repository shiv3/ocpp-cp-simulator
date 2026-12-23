import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toJsonReport } from "../../packages/suite/src/format";
import { toJunit } from "../../packages/suite/src/junit";
import type { SuiteResult } from "../../packages/suite/src/runSuite";
import {
  LedgerError,
  check,
  outcomesOfJsonReport,
  outcomesOfJunit,
  parseLedger,
} from "../check-suite-deviations";

const SCRIPT = join(import.meta.dir, "..", "check-suite-deviations.ts");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const result = (
  rows: Array<[string, "PASS" | "FAIL" | "WARN" | "SKIP"]>,
): SuiteResult => ({
  version: "OCPP-2.0.1",
  csms: "ws://x/ocpp",
  summary: {
    pass: rows.filter((r) => r[1] === "PASS").length,
    fail: rows.filter((r) => r[1] === "FAIL").length,
    warn: rows.filter((r) => r[1] === "WARN").length,
    skip: rows.filter((r) => r[1] === "SKIP").length,
  },
  results: rows.map(([templateId, outcome]) => ({
    templateId,
    outcome,
    durationMs: 1,
    ...(outcome === "PASS" ? {} : { reason: "r" }),
  })),
});
const outcomes = (rows: Array<[string, "PASS" | "FAIL" | "WARN" | "SKIP"]>) =>
  outcomesOfJunit(toJunit(result(rows)));

const LEDGER = `
deviations:
  - template: b
    ocpp: "2.0.1"
    expected: FAIL
    reason: the CSMS answers Accepted
    link: https://example.test/issue/1
  - template: other-version
    ocpp: "1.6"
    expected: SKIP
    reason: not this version
`;

describe("the ledgers in the repository (#1172)", () => {
  const peersDir = join(import.meta.dir, "..", "..", "e2e", "csms-peers");
  for (const peer of ["gocpp", "citrineos", "steve"]) {
    it(`${peer}/deviations.yaml is a valid ledger`, () => {
      const entries = parseLedger(
        readFileSync(join(peersDir, peer, "deviations.yaml"), "utf8"),
      );
      for (const e of entries) expect(e.reason.length).toBeGreaterThan(20);
    });
  }
});

describe("the ledger of known deviations (#1172)", () => {
  it("reads the outcomes the suite's own JUnit writer makes", () => {
    expect([
      ...outcomes([
        ["a", "PASS"],
        ["b", "FAIL"],
        ["c", "WARN"],
        ["d", "SKIP"],
      ]),
    ]).toEqual([
      ["a", "PASS"],
      ["b", "FAIL"],
      ["c", "WARN"],
      ["d", "SKIP"],
    ]);
  });

  it("everything unlisted passes and the listed outcome is met: nothing to report", () => {
    const r = check(
      outcomes([
        ["a", "PASS"],
        ["b", "FAIL"],
      ]),
      parseLedger(LEDGER),
      "2.0.1",
    );
    expect(r.failures).toEqual([]);
    expect(r.stale).toEqual([]);
  });

  it("an unlisted template that does not pass fails, whatever the outcome", () => {
    for (const bad of ["FAIL", "WARN", "SKIP"] as const) {
      const r = check(
        outcomes([
          ["a", bad],
          ["b", "FAIL"],
        ]),
        parseLedger(LEDGER),
        "2.0.1",
      );
      expect(r.failures).toHaveLength(1);
      expect(r.failures[0]).toContain("a:");
    }
  });

  it("a listed template with another outcome than the listed one fails", () => {
    const r = check(
      outcomes([
        ["a", "PASS"],
        ["b", "WARN"],
      ]),
      parseLedger(LEDGER),
      "2.0.1",
    );
    expect(r.failures).toEqual(["b: WARN, the ledger lists FAIL"]);
  });

  it("a listed deviation that now passes is reported and does not fail", () => {
    const r = check(
      outcomes([
        ["a", "PASS"],
        ["b", "PASS"],
      ]),
      parseLedger(LEDGER),
      "2.0.1",
    );
    expect(r.failures).toEqual([]);
    expect(r.stale.map((d) => d.template)).toEqual(["b"]);
  });

  it("an entry whose template is not in the report fails", () => {
    const r = check(outcomes([["a", "PASS"]]), parseLedger(LEDGER), "2.0.1");
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain("not in the report");
  });

  it("an empty report fails", () => {
    expect(
      check(new Map(), parseLedger("deviations: []"), "2.0.1").failures,
    ).toHaveLength(1);
    expect(outcomesOfJunit("<testsuites></testsuites>").size).toBe(0);
  });

  it("only the entries of the checked OCPP version count", () => {
    const r = check(
      outcomes([["other-version", "FAIL"]]),
      parseLedger(LEDGER),
      "2.0.1",
    );
    expect(r.failures[0]).toContain("other-version: FAIL");
    expect(
      check(outcomes([["other-version", "SKIP"]]), parseLedger(LEDGER), "1.6")
        .failures,
    ).toEqual([]);
  });

  describe("strict validation", () => {
    const entry = (extra: string) =>
      `deviations:\n  - template: a\n    ocpp: "2.0.1"\n    expected: FAIL\n    reason: why\n${extra}`;
    it("accepts a complete entry and an empty list", () => {
      expect(parseLedger(entry(""))).toHaveLength(1);
      expect(parseLedger("deviations: []")).toEqual([]);
    });
    it("rejects what is not a ledger", () => {
      const bad = [
        "{ not yaml: [",
        "- just a list",
        "other: 1\ndeviations: []",
        "deviations: nope",
        entry("    surprise: 1\n"),
        entry("    link: not-a-url\n"),
        entry("").replace("FAIL", "PASS"),
        entry("").replace("FAIL", "fail"),
        entry("").replace('"2.0.1"', '"2.0"'),
        entry("").replace("reason: why", 'reason: ""'),
        entry("").replace("    reason: why\n", ""),
        entry("").replace("template: a", "template: 7"),
        entry("") + entry("").split("\n").slice(1).join("\n"),
      ];
      for (const text of bad) {
        expect(() => parseLedger(text)).toThrow(LedgerError);
      }
    });
  });

  describe("the command", () => {
    const run = (junit: string, ledger: string, ocpp = "2.0.1") => {
      const dir = mkdtempSync(join(tmpdir(), "ledger-"));
      dirs.push(dir);
      const j = join(dir, "junit.xml");
      const l = join(dir, "deviations.yaml");
      const s = join(dir, "summary.md");
      writeFileSync(j, junit);
      writeFileSync(l, ledger);
      writeFileSync(s, "");
      const r = Bun.spawnSync(["bun", SCRIPT, j, l, ocpp, "--summary", s], {
        stdout: "pipe",
        stderr: "pipe",
      });
      return {
        status: r.exitCode,
        out: r.stdout.toString(),
        err: r.stderr.toString(),
        summary: readFileSync(s, "utf8"),
      };
    };
    it("exit 0 when the ledger holds", () => {
      const r = run(
        toJunit(
          result([
            ["a", "PASS"],
            ["b", "FAIL"],
          ]),
        ),
        LEDGER,
      );
      expect(r.status).toBe(0);
    });
    it("a fixed deviation: exit 0, a warning annotation and a summary line", () => {
      const r = run(
        toJunit(
          result([
            ["a", "PASS"],
            ["b", "PASS"],
          ]),
        ),
        LEDGER,
      );
      expect(r.status).toBe(0);
      expect(r.out).toContain("::warning");
      expect(r.out).toContain("remove its entry");
      expect(r.summary).toContain("remove the entry");
    });
    it("exit 1 on a difference, with the summary naming it", () => {
      const r = run(
        toJunit(
          result([
            ["a", "FAIL"],
            ["b", "FAIL"],
          ]),
        ),
        LEDGER,
      );
      expect(r.status).toBe(1);
      expect(r.err).toContain("a: FAIL");
      expect(r.summary).toContain("FAILED");
    });
    it("exit 1 on an empty report", () => {
      expect(run("<testsuites></testsuites>", "deviations: []").status).toBe(1);
    });
    it("exit 2 on malformed YAML, an unknown key, an unreadable file and bad usage", () => {
      const junit = toJunit(result([["a", "PASS"]]));
      expect(run(junit, "{ nope: [").status).toBe(2);
      expect(run(junit, "deviations: []\nextra: 1").status).toBe(2);
      expect(run(junit, "deviations: []", "9.9").status).toBe(2);
      const r = Bun.spawnSync(
        ["bun", SCRIPT, "/nonexistent.xml", "/nonexistent.yaml", "2.0.1"],
        {
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(r.exitCode).toBe(2);
      expect(
        Bun.spawnSync(["bun", SCRIPT], { stdout: "pipe", stderr: "pipe" })
          .exitCode,
      ).toBe(2);
    });
  });
});

describe("the --json report (SPEC-08)", () => {
  const withRun = (
    templateId: string,
    outcome: "PASS" | "FAIL",
    failing: string[],
  ) => ({
    templateId,
    outcome,
    durationMs: 1,
    run: {
      runId: "r",
      verdict: outcome,
      compatibilityVerdict: "PASS" as const,
      executionState: "completed",
      durationMs: 1,
      transcript: [],
      errors: [],
      assertions: failing.map((id) => ({
        id,
        type: "ocpp_present",
        status: "failed" as const,
        description: id,
        severity: "failure" as const,
      })),
    },
  });
  const report = (
    rows: ReturnType<typeof withRun>[],
    version = "OCPP-2.0.1",
  ): string =>
    JSON.stringify(
      toJsonReport({
        version,
        csms: "ws://x/ocpp",
        summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
        results: rows,
      } as SuiteResult),
    );
  const PINNED = `deviations:\n  - {template: b, ocpp: "2.0.1", expected: FAIL, reason: the CSMS answers Accepted, assertions: [rejected]}\n`;

  it("reads outcomes, failing assertion ids and the version as data", () => {
    const read = outcomesOfJsonReport(
      report([
        withRun("a", "PASS", []),
        withRun("b", "FAIL", ["x", "rejected"]),
      ]),
    );
    expect(read.ocpp).toBe("2.0.1");
    expect([...read.outcomes]).toEqual([
      ["a", { outcome: "PASS", failing: [] }],
      ["b", { outcome: "FAIL", failing: ["rejected", "x"] }],
    ]);
  });

  const runScript = (text: string, ledger: string, ocpp = "2.0.1") => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-json-"));
    dirs.push(dir);
    const f = join(dir, "report.json");
    const l = join(dir, "deviations.yaml");
    writeFileSync(f, text);
    writeFileSync(l, ledger);
    const r = Bun.spawnSync(["bun", SCRIPT, f, l, ocpp], {
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      status: r.exitCode,
      out: r.stdout.toString(),
      err: r.stderr.toString(),
    };
  };

  it("passes when exactly the listed assertions fail, and fails on another one", () => {
    const ok = runScript(
      report([withRun("a", "PASS", []), withRun("b", "FAIL", ["rejected"])]),
      PINNED,
    );
    expect(ok.status).toBe(0);
    expect(ok.out).not.toContain("deprecated");
    const other = runScript(
      report([withRun("a", "PASS", []), withRun("b", "FAIL", ["timeout"])]),
      PINNED,
    );
    expect(other.status).toBe(1);
    expect(other.err).toContain(
      "b: FAIL with failing assertions [timeout], the ledger lists [rejected]",
    );
  });

  it("refuses a report of another OCPP version than asked (exit 2)", () => {
    const r = runScript(
      report([withRun("a", "PASS", [])], "OCPP-1.6J"),
      "deviations: []",
      "2.0.1",
    );
    expect(r.status).toBe(2);
    expect(r.err).toContain("the report is of OCPP 1.6");
  });

  it("still reads JUnit and an entry without assertions, each with a deprecation warning", () => {
    const r = runScript(
      toJunit(
        result([
          ["a", "PASS"],
          ["b", "FAIL"],
        ]),
      ),
      LEDGER,
    );
    expect(r.status).toBe(0);
    expect(r.out).toContain("::warning title=deprecated report::");
    expect(r.out).toContain("::warning title=deprecated entry::b (2.0.1)");
  });
});
