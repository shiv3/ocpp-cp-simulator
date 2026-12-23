import { describe, expect, it } from "bun:test";
import {
  LedgerError,
  check,
  judge,
  parseLedger,
  staleDeviationReason,
} from "../deviations";
import { formatResultLine, formatSummary, toJsonReport } from "../format";
import { toHtml } from "../html";
import { toJunit } from "../junit";
import { toMarkdown } from "../markdown";
import { exitCodeOf, runSuite } from "../runSuite";
import { failed, fakeDriver, run, template } from "./fakeDriver";

const LEDGER = `
deviations:
  - template: t-fail
    ocpp: "1.6"
    expected: FAIL
    reason: the CSMS accepts any id token
    link: https://example.test/issue/1
  - template: t-pass
    ocpp: "1.6"
    expected: FAIL
    reason: fixed upstream
  - template: t-warn
    ocpp: "1.6"
    expected: FAIL
    reason: listed as FAIL but it only warns
  - template: t-other
    ocpp: "2.0.1"
    expected: FAIL
    reason: another version
  - template: t-not-selected
    ocpp: "1.6"
    expected: FAIL
    reason: not part of this run
`;

describe("parseLedger", () => {
  it("reads the entries", () => {
    expect(parseLedger(LEDGER)).toHaveLength(5);
  });
  it.each([
    ["deviations: {}", "must be a list"],
    ["foo: 1\ndeviations: []", 'unknown top-level key "foo"'],
    [
      'deviations:\n  - {template: a, ocpp: "1.5", expected: FAIL, reason: r}',
      '"ocpp" must be one of',
    ],
    [
      'deviations:\n  - {template: a, ocpp: "1.6", expected: PASS, reason: r}',
      "a PASS is not a deviation",
    ],
    [
      'deviations:\n  - {template: a, ocpp: "1.6", expected: FAIL, reason: r, extra: 1}',
      'unknown key "extra"',
    ],
    [
      'deviations:\n  - {template: a, ocpp: "1.6", expected: FAIL, reason: r}\n  - {template: a, ocpp: "1.6", expected: WARN, reason: r}',
      "listed twice",
    ],
  ])("refuses %#", (text, message) => {
    expect(() => parseLedger(text)).toThrow(LedgerError);
    expect(() => parseLedger(text)).toThrow(message);
  });
  it("accepts JSON, which is YAML", () => {
    expect(
      parseLedger(
        '{"deviations":[{"template":"a","ocpp":"2.1","expected":"SKIP","reason":"r"}]}',
      ),
    ).toHaveLength(1);
  });
});

describe("check (the script's full-set check)", () => {
  it("lists a stale entry and a mismatch", () => {
    const ledger = parseLedger(LEDGER);
    const r = check(
      new Map([
        ["t-fail", "FAIL"],
        ["t-pass", "PASS"],
        ["t-warn", "WARN"],
      ]),
      ledger,
      "1.6",
    );
    expect(r.stale.map((d) => d.template)).toEqual(["t-pass"]);
    expect(r.failures.join("\n")).toContain(
      "t-warn: WARN, the ledger lists FAIL",
    );
  });
});

describe("judge", () => {
  const [fail] = parseLedger(LEDGER);
  it("maps each situation", () => {
    expect(judge("FAIL", fail).kind).toBe("known");
    expect(judge("PASS", fail).kind).toBe("stale");
    expect(judge("WARN", fail).kind).toBe("mismatch");
    expect(judge("FAIL", undefined).kind).toBe("unlisted");
  });
});

async function suiteWith(
  opts: { failOnStale?: boolean; ledger?: string } = {},
) {
  const { driver } = fakeDriver({
    templates: [
      template("t-fail"),
      template("t-pass"),
      template("t-warn"),
      template("t-new"),
    ],
    runs: {
      "t-fail": run("FAIL", { assertions: [failed("a1")] }),
      "t-pass": run("PASS"),
      "t-warn": run("PASS", {
        compatibilityVerdict: "WARNING",
        assertions: [{ ...failed("w"), severity: "warning" }],
      }),
      "t-new": run("FAIL", { assertions: [failed("a2")] }),
    },
  });
  return runSuite({
    driver,
    version: "OCPP-1.6J",
    csms: "ws://x",
    select: ["t-"],
    ...(opts.ledger === undefined
      ? {}
      : { deviations: parseLedger(opts.ledger) }),
    ...(opts.failOnStale ? { failOnStaleDeviation: true } : {}),
  });
}

describe("runSuite with a ledger", () => {
  it("turns a listed outcome into KNOWN, notes the stale entry and keeps other failures", async () => {
    const result = await suiteWith({ ledger: LEDGER });
    const by = Object.fromEntries(result.results.map((r) => [r.templateId, r]));
    expect(by["t-fail"].outcome).toBe("KNOWN");
    expect(by["t-fail"].deviation).toEqual({
      expected: "FAIL",
      reason: "the CSMS accepts any id token",
      link: "https://example.test/issue/1",
    });
    expect(by["t-pass"].outcome).toBe("PASS");
    expect(by["t-warn"].outcome).toBe("WARN");
    expect(by["t-warn"].reason).toContain(
      "the ledger lists FAIL for it, not WARN",
    );
    expect(by["t-new"].outcome).toBe("FAIL");
    expect(result.summary).toEqual({
      pass: 1,
      fail: 1,
      warn: 1,
      skip: 0,
      known: 1,
    });
    expect(result.staleDeviations?.map((d) => d.template)).toEqual(["t-pass"]);
    // t-new still fails the run; stale alone does not.
    expect(exitCodeOf(result)).toBe(1);
  });

  it("a run whose only failure is known exits 0; stale exits 1 only when asked", async () => {
    const only = `deviations:\n  - {template: t-fail, ocpp: "1.6", expected: FAIL, reason: r}\n  - {template: t-new, ocpp: "1.6", expected: FAIL, reason: r}\n  - {template: t-pass, ocpp: "1.6", expected: FAIL, reason: r}\n  - {template: t-warn, ocpp: "1.6", expected: WARN, reason: r}\n`;
    const result = await suiteWith({ ledger: only });
    expect(result.summary.fail).toBe(0);
    expect(exitCodeOf(result)).toBe(0);
    const strict = await suiteWith({ ledger: only, failOnStale: true });
    expect(exitCodeOf(strict)).toBe(1);
    expect(
      staleDeviationReason(strict.staleDeviations, strict.failOnStaleDeviation),
    ).toContain("t-pass");
  });

  it("ignores entries of another version and of unselected templates", async () => {
    const result = await suiteWith({ ledger: LEDGER });
    expect(JSON.stringify(result)).not.toContain("t-other");
    expect(result.staleDeviations?.map((d) => d.template)).not.toContain(
      "t-not-selected",
    );
  });

  it("without a ledger nothing changes", async () => {
    const result = await suiteWith();
    expect(result.summary).toEqual({ pass: 1, fail: 2, warn: 1, skip: 0 });
    expect("staleDeviations" in result).toBe(false);
    expect(toMarkdown(result)).not.toContain("KNOWN");
    expect(toHtml(result)).not.toContain("KNOWN");
    expect(formatSummary(result)).not.toContain("known");
    expect(toJunit(result)).not.toContain("known deviation");
    expect("deviation" in toJsonReport(result).results).toBe(false);
  });

  it("every format shows the known deviation, its reason and the stale entry", async () => {
    const result = await suiteWith({ ledger: LEDGER, failOnStale: true });
    const known = result.results[0];
    expect(formatResultLine(known)).toContain("KNOWN  t-fail");
    expect(formatResultLine(known)).toContain("the CSMS accepts any id token");
    const summary = formatSummary(result);
    expect(summary).toContain("1 known deviation(s)");
    expect(summary).toContain("t-pass now passes");
    expect(summary).toContain("--fail-on-stale-deviation");
    const json = toJsonReport(result) as {
      results: Array<{ outcome: string; deviation?: unknown }>;
      staleDeviations: unknown[];
      summary: { known: number };
    };
    expect(json.results[0].outcome).toBe("KNOWN");
    expect(json.results[0].deviation).toBeDefined();
    expect(json.staleDeviations).toHaveLength(1);
    expect(json.summary.known).toBe(1);
    const junit = toJunit(result);
    expect(junit).toContain(
      '<skipped message="known deviation (FAIL): the CSMS accepts any id token https://example.test/issue/1"/>',
    );
    expect(junit).toContain('name="stale deviations"');
    expect(toMarkdown(result)).toContain("### KNOWN (1)");
    expect(toMarkdown(result)).toContain("Stale deviations");
    expect(toHtml(result)).toContain('<td class="KNOWN">KNOWN</td>');
  });
});
