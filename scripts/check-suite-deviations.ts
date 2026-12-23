/**
 * Checks the report of a `suite run` against the known-deviations ledger of a
 * CSMS peer (e2e/csms-peers/<peer>/deviations.yaml). The ledger lists only the
 * deviations: every template that is not listed must PASS.
 *
 *   bun scripts/check-suite-deviations.ts <report> <deviations.yaml> <ocpp> [--summary <file>]
 *
 * <report> is the `suite run --json` output (read as structured data: the
 * outcome, the failing assertion ids, the OCPP version). A JUnit file from
 * `--junit` is still read, with a deprecation warning: its outcomes are
 * inferred from element presence and it carries no assertion ids, so an entry
 * that lists `assertions` cannot be checked against it.
 *
 * Rules (the first group fails the job, exit 1):
 *   - a template that is not listed and does not PASS;
 *   - a listed template with another outcome than the listed one (and not PASS);
 *   - a listed template whose failing assertions differ from the entry's
 *     `assertions`, when the entry lists them;
 *   - a listed template that is not in the report;
 *   - an empty report.
 * A listed deviation that now PASSES does not fail: it is reported as a warning
 * annotation and in the step summary, so the entry can be removed.
 * Exit 2: a file cannot be read, the YAML is malformed, it has an unknown key,
 * or the report is of another OCPP version than <ocpp>.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";
import {
  DEVIATION_OUTCOMES,
  LedgerError,
  OCPP_VERSIONS,
  check,
  failingAssertionIds,
  ledgerDeprecations,
  parseLedger,
  type CheckResult,
  type CheckedOutcome,
  type CheckedTemplate,
} from "../packages/suite/src/deviations";
import { versionLabel } from "../packages/suite/src/select";

export type { CheckResult, Deviation } from "../packages/suite/src/deviations";
export {
  DEVIATION_OUTCOMES,
  LedgerError,
  OCPP_VERSIONS,
  check,
  parseLedger,
} from "../packages/suite/src/deviations";

export type Outcome = CheckedOutcome;

/** Template id to outcome, read from a JUnit file written by `suite run --junit`. */
export function outcomesOfJunit(xml: string): Map<string, Outcome> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    isArray: (name) => name === "testcase" || name === "testsuite",
  });
  const doc = parser.parse(xml) as {
    testsuites?: { testsuite?: Array<{ testcase?: unknown[] }> };
  };
  const out = new Map<string, Outcome>();
  for (const suite of doc.testsuites?.testsuite ?? []) {
    for (const raw of suite.testcase ?? []) {
      const tc = raw as Record<string, unknown>;
      const name = String(tc["@_name"]);
      let outcome: Outcome;
      if ("error" in tc) outcome = "ERROR";
      else if ("failure" in tc) outcome = "FAIL";
      else if ("skipped" in tc) outcome = "SKIP";
      else if ("system-out" in tc) outcome = "WARN";
      else outcome = "PASS";
      out.set(name, outcome);
    }
  }
  return out;
}

const JSON_OUTCOMES = new Set(["PASS", "FAIL", "WARN", "SKIP", "KNOWN"]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The templates of a `suite run --json` report and its OCPP version
 *  (`"2.0.1"`). Throws LedgerError for a report the check cannot use. */
export function outcomesOfJsonReport(text: string): {
  readonly ocpp: string;
  readonly outcomes: Map<string, CheckedTemplate>;
} {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new LedgerError("the report is not valid JSON");
  }
  if (!isRecord(doc) || !Array.isArray(doc.results)) {
    throw new LedgerError("the report has no `results` list");
  }
  if (typeof doc.version !== "string") {
    throw new LedgerError("the report has no `version`");
  }
  if (typeof doc.setupError === "string") {
    throw new LedgerError(`the run was not completed: ${doc.setupError}`);
  }
  const outcomes = new Map<string, CheckedTemplate>();
  doc.results.forEach((raw: unknown, i: number) => {
    if (
      !isRecord(raw) ||
      typeof raw.templateId !== "string" ||
      typeof raw.outcome !== "string" ||
      !JSON_OUTCOMES.has(raw.outcome)
    ) {
      throw new LedgerError(`results[${i}] has no templateId or outcome`);
    }
    // A run given --deviations itself marks what its ledger listed as KNOWN.
    let outcome = raw.outcome as CheckedOutcome | "KNOWN";
    if (outcome === "KNOWN") {
      const expected = isRecord(raw.deviation)
        ? raw.deviation.expected
        : undefined;
      if (!(DEVIATION_OUTCOMES as readonly unknown[]).includes(expected)) {
        throw new LedgerError(`results[${i}] is KNOWN without its deviation`);
      }
      outcome = expected as CheckedOutcome;
    }
    const assertions = Array.isArray(raw.assertions)
      ? raw.assertions.filter(
          (a): a is { id: string; status: string } =>
            isRecord(a) &&
            typeof a.id === "string" &&
            typeof a.status === "string",
        )
      : [];
    outcomes.set(raw.templateId, {
      outcome,
      failing: failingAssertionIds(assertions),
    });
  });
  return { ocpp: versionLabel(doc.version), outcomes };
}

/** The OCPP version a JUnit file of `suite run` names, or undefined. */
function ocppOfJunit(xml: string): string | undefined {
  const m = /<property name="ocpp-version" value="([^"]*)"\/>/.exec(xml);
  return m ? versionLabel(m[1]!) : undefined;
}

/** Reads either report; JUnit with a deprecation warning. */
function readReport(text: string): {
  readonly ocpp: string | undefined;
  readonly outcomes: ReadonlyMap<string, CheckedOutcome | CheckedTemplate>;
} {
  if (text.trimStart().startsWith("{")) return outcomesOfJsonReport(text);
  console.log(
    "::warning title=deprecated report::reading outcomes from JUnit is deprecated: pass the `suite run --json` report, which carries the outcome and the failing assertion ids as data",
  );
  return { ocpp: ocppOfJunit(text), outcomes: outcomesOfJunit(text) };
}

function main(): void {
  const argv = process.argv.slice(2);
  let summaryFile: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--summary") summaryFile = argv[++i];
    else positional.push(argv[i]!);
  }
  const [reportFile, ledgerFile, ocpp] = positional;
  if (!reportFile || !ledgerFile || !ocpp || positional.length !== 3) {
    console.error(
      "usage: bun scripts/check-suite-deviations.ts <report.json | junit.xml> <deviations.yaml> <ocpp> [--summary <file>]",
    );
    process.exit(2);
  }
  let result: CheckResult;
  try {
    if (!(OCPP_VERSIONS as readonly string[]).includes(ocpp)) {
      throw new LedgerError(`ocpp must be one of ${OCPP_VERSIONS.join(", ")}`);
    }
    const ledger = parseLedger(readFileSync(ledgerFile, "utf8"));
    for (const w of ledgerDeprecations(ledger)) {
      if (w.includes(`(${ocpp})`))
        console.log(`::warning title=deprecated entry::${w}`);
    }
    const report = readReport(readFileSync(reportFile, "utf8"));
    if (report.ocpp !== undefined && report.ocpp !== ocpp) {
      throw new LedgerError(
        `the report is of OCPP ${report.ocpp}, the check was asked for ${ocpp}`,
      );
    }
    result = check(report.outcomes, ledger, ocpp);
  } catch (error) {
    console.error(
      `check-suite-deviations: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  const lines: string[] = [];
  for (const d of result.stale) {
    const msg = `${d.template} (${d.ocpp}) now passes: remove its entry from ${ledgerFile}`;
    console.log(`::warning title=deviation fixed::${msg}`);
    lines.push(`- ${msg}`);
  }
  if (summaryFile !== undefined || process.env.GITHUB_STEP_SUMMARY) {
    const target = summaryFile ?? process.env.GITHUB_STEP_SUMMARY!;
    const body = [
      `### Ledger check, ${ocpp}: ${result.failures.length === 0 ? "ok" : "FAILED"}`,
      "",
      `${result.checked} templates in the report.`,
      ...(result.stale.length > 0
        ? ["", "Deviations that now pass (remove the entry):", ...lines]
        : []),
      ...(result.failures.length > 0
        ? ["", "Differences:", ...result.failures.map((f) => `- ${f}`)]
        : []),
      "",
    ].join("\n");
    appendFileSync(target, body);
  }
  if (result.failures.length > 0) {
    console.error(
      `${result.failures.length} difference(s) from ${ledgerFile}:`,
    );
    for (const f of result.failures) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log(
    `${result.checked} templates checked against ${ledgerFile}: no unexpected outcome` +
      (result.stale.length > 0
        ? `, ${result.stale.length} entry(ies) to remove`
        : ""),
  );
}

if (import.meta.main) main();
