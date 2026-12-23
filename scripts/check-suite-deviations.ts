/**
 * Checks the JUnit report of a `suite run` against the known-deviations ledger of
 * a CSMS peer (e2e/csms-peers/<peer>/deviations.yaml). The ledger lists only the
 * deviations: every template that is not listed must PASS.
 *
 *   bun scripts/check-suite-deviations.ts <junit.xml> <deviations.yaml> <ocpp> [--summary <file>]
 *
 * Rules (the first group fails the job, exit 1):
 *   - a template that is not listed and does not PASS;
 *   - a listed template with another outcome than the listed one (and not PASS);
 *   - a listed template that is not in the report;
 *   - an empty report.
 * A listed deviation that now PASSES does not fail: it is reported as a warning
 * annotation and in the step summary, so the entry can be removed.
 * Exit 2: a file cannot be read, the YAML is malformed, or it has an unknown key.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";
import {
  LedgerError,
  OCPP_VERSIONS,
  check,
  parseLedger,
  type CheckResult,
  type CheckedOutcome,
} from "../packages/suite/src/deviations";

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

function main(): void {
  const argv = process.argv.slice(2);
  let summaryFile: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--summary") summaryFile = argv[++i];
    else positional.push(argv[i]!);
  }
  const [junitFile, ledgerFile, ocpp] = positional;
  if (!junitFile || !ledgerFile || !ocpp || positional.length !== 3) {
    console.error(
      "usage: bun scripts/check-suite-deviations.ts <junit.xml> <deviations.yaml> <ocpp> [--summary <file>]",
    );
    process.exit(2);
  }
  let result: CheckResult;
  try {
    if (!(OCPP_VERSIONS as readonly string[]).includes(ocpp)) {
      throw new LedgerError(`ocpp must be one of ${OCPP_VERSIONS.join(", ")}`);
    }
    const ledger = parseLedger(readFileSync(ledgerFile, "utf8"));
    const actual = outcomesOfJunit(readFileSync(junitFile, "utf8"));
    result = check(actual, ledger, ocpp);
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
