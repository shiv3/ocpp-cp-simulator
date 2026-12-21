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
import { parse as parseYaml } from "yaml";

export type Outcome = "PASS" | "FAIL" | "WARN" | "SKIP" | "ERROR";
export const OCPP_VERSIONS = ["1.6", "2.0.1", "2.1"] as const;
export const DEVIATION_OUTCOMES = ["FAIL", "WARN", "SKIP"] as const;

export interface Deviation {
  readonly template: string;
  readonly ocpp: string;
  readonly expected: (typeof DEVIATION_OUTCOMES)[number];
  readonly reason: string;
  readonly link?: string;
}

/** A ledger or report that cannot be used (exit 2), as opposed to a failed check. */
export class LedgerError extends Error {}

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

const ENTRY_KEYS = new Set(["template", "ocpp", "expected", "reason", "link"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parses and strictly validates a ledger. Throws LedgerError. */
export function parseLedger(text: string): Deviation[] {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (error) {
    throw new LedgerError(
      `malformed YAML: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
    );
  }
  if (!isPlainObject(doc)) {
    throw new LedgerError(
      "the ledger must be a mapping with a `deviations` list",
    );
  }
  for (const key of Object.keys(doc)) {
    if (key !== "deviations")
      throw new LedgerError(`unknown top-level key "${key}"`);
  }
  const list = doc.deviations;
  if (!Array.isArray(list)) {
    throw new LedgerError("`deviations` must be a list (an empty one is `[]`)");
  }
  const out: Deviation[] = [];
  const seen = new Set<string>();
  list.forEach((raw, i) => {
    const where = `deviations[${i}]`;
    if (!isPlainObject(raw))
      throw new LedgerError(`${where} must be a mapping`);
    for (const key of Object.keys(raw)) {
      if (!ENTRY_KEYS.has(key))
        throw new LedgerError(`${where}: unknown key "${key}"`);
    }
    const str = (key: string, required: boolean): string | undefined => {
      const v = raw[key];
      if (v === undefined || v === null) {
        if (required) throw new LedgerError(`${where}: "${key}" is required`);
        return undefined;
      }
      if (typeof v !== "string" || v.trim() === "") {
        throw new LedgerError(`${where}: "${key}" must be a non-empty string`);
      }
      return v;
    };
    const template = str("template", true)!;
    const ocpp = str("ocpp", true)!;
    const expected = str("expected", true)!;
    const reason = str("reason", true)!;
    const link = str("link", false);
    if (!(OCPP_VERSIONS as readonly string[]).includes(ocpp)) {
      throw new LedgerError(
        `${where}: "ocpp" must be one of ${OCPP_VERSIONS.join(", ")}`,
      );
    }
    if (!(DEVIATION_OUTCOMES as readonly string[]).includes(expected)) {
      throw new LedgerError(
        `${where}: "expected" must be one of ${DEVIATION_OUTCOMES.join(", ")} (a PASS is not a deviation)`,
      );
    }
    if (link !== undefined && !/^https?:\/\/\S+$/.test(link)) {
      throw new LedgerError(`${where}: "link" must be an http(s) URL`);
    }
    const key = `${ocpp}\u0000${template}`;
    if (seen.has(key))
      throw new LedgerError(`${where}: ${template} (${ocpp}) is listed twice`);
    seen.add(key);
    out.push({
      template,
      ocpp,
      expected: expected as Deviation["expected"],
      reason,
      ...(link === undefined ? {} : { link }),
    });
  });
  return out;
}

export interface CheckResult {
  /** Fail the job. */
  readonly failures: string[];
  /** Listed deviations that now pass: remove the entry. */
  readonly stale: Deviation[];
  readonly checked: number;
}

export function check(
  actual: ReadonlyMap<string, Outcome>,
  ledger: readonly Deviation[],
  ocpp: string,
): CheckResult {
  const failures: string[] = [];
  const stale: Deviation[] = [];
  if (actual.size === 0) {
    failures.push("the report has no template results");
    return { failures, stale, checked: 0 };
  }
  const listed = new Map(
    ledger.filter((d) => d.ocpp === ocpp).map((d) => [d.template, d]),
  );
  for (const [id, got] of actual) {
    const entry = listed.get(id);
    if (entry === undefined) {
      if (got !== "PASS") {
        failures.push(
          `${id}: ${got}, and it is not in the ledger (every unlisted template must PASS)`,
        );
      }
    } else if (got === "PASS") {
      stale.push(entry);
    } else if (got !== entry.expected) {
      failures.push(`${id}: ${got}, the ledger lists ${entry.expected}`);
    }
  }
  for (const [id, entry] of listed) {
    if (!actual.has(id)) {
      failures.push(
        `${id}: listed in the ledger (${entry.expected}) but not in the report`,
      );
    }
  }
  return { failures, stale, checked: actual.size };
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
