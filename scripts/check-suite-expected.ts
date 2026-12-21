/**
 * Compares the JUnit report of a `suite run` with a list of expected outcomes
 * (e2e/suite/expected-<version>.txt, one `<template id> PASS|FAIL|WARN|SKIP` per
 * line, `#` comments). Any difference fails, in either direction: a template
 * that now passes where a FAIL was expected is as much a change as the other
 * way round, and a template that is not listed (a new one) or is missing from
 * the report counts too.
 *
 *   bun scripts/check-suite-expected.ts <junit.xml> <expected.txt>
 *
 * Exit 0: the same. Exit 1: a difference (listed). Exit 2: a file cannot be read.
 */
import { readFileSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";

export type Outcome = "PASS" | "FAIL" | "WARN" | "SKIP";

/** Template id to outcome, read from a JUnit file written by `suite run --junit`. */
export function outcomesOfJunit(xml: string): Map<string, string> {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    isArray: (name) => name === "testcase" || name === "testsuite",
  });
  const doc = parser.parse(xml) as {
    testsuites?: { testsuite?: Array<{ testcase?: unknown[] }> };
  };
  const out = new Map<string, string>();
  for (const suite of doc.testsuites?.testsuite ?? []) {
    for (const raw of suite.testcase ?? []) {
      const tc = raw as Record<string, unknown>;
      const name = String(tc["@_name"]);
      let outcome: string;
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

export function parseExpected(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [i, line] of text.split("\n").entries()) {
    const t = line.trim();
    if (t === "" || t.startsWith("#")) continue;
    const m = /^(\S+)\s+(PASS|FAIL|WARN|SKIP)$/.exec(t);
    if (!m)
      throw new Error(
        `line ${i + 1}: expected "<template id> PASS|FAIL|WARN|SKIP"`,
      );
    if (out.has(m[1]!))
      throw new Error(`line ${i + 1}: ${m[1]} is listed twice`);
    out.set(m[1]!, m[2]!);
  }
  return out;
}

/** The differences, one line each; empty when the two agree. */
export function differences(
  actual: ReadonlyMap<string, string>,
  expected: ReadonlyMap<string, string>,
): string[] {
  const out: string[] = [];
  for (const [id, want] of expected) {
    const got = actual.get(id);
    if (got === undefined)
      out.push(`${id}: expected ${want}, not in the report`);
    else if (got !== want) out.push(`${id}: expected ${want}, got ${got}`);
  }
  for (const [id, got] of actual) {
    if (!expected.has(id)) out.push(`${id}: ${got}, not in the expected list`);
  }
  return out;
}

if (import.meta.main) {
  const [junitFile, expectedFile] = process.argv.slice(2);
  if (!junitFile || !expectedFile) {
    console.error(
      "usage: bun scripts/check-suite-expected.ts <junit.xml> <expected.txt>",
    );
    process.exit(2);
  }
  let diffs: string[];
  let count: number;
  try {
    const actual = outcomesOfJunit(readFileSync(junitFile, "utf8"));
    const expected = parseExpected(readFileSync(expectedFile, "utf8"));
    diffs = differences(actual, expected);
    count = expected.size;
  } catch (error) {
    console.error(
      `check-suite-expected: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  if (diffs.length > 0) {
    console.error(`${diffs.length} template(s) differ from ${expectedFile}:`);
    for (const d of diffs) console.error(`  ${d}`);
    process.exit(1);
  }
  console.log(`all ${count} templates have the expected outcome`);
}
