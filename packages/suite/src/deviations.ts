import { parse as parseYaml } from "yaml";

/**
 * The known-deviations ledger: the deviations of a CSMS that are accepted, so
 * that a run is green when it ends as listed and red on anything new. Used by
 * `suite run --deviations` and by `scripts/check-suite-deviations.ts`.
 */
export type CheckedOutcome = "PASS" | "FAIL" | "WARN" | "SKIP" | "ERROR";
export const OCPP_VERSIONS = ["1.6", "2.0.1", "2.1"] as const;
export const DEVIATION_OUTCOMES = ["FAIL", "WARN", "SKIP"] as const;

export interface Deviation {
  readonly template: string;
  readonly ocpp: string;
  readonly expected: (typeof DEVIATION_OUTCOMES)[number];
  readonly reason: string;
  readonly link?: string;
  /**
   * The ids of the template's assertions that fail as the deviation describes
   * (`FAIL` / `WARN` only), sorted. The template matches the entry only when
   * exactly these fail, so a new failure in a listed template is not hidden
   * behind the old one. Absent: any failure with the expected outcome matches
   * (deprecated, see {@link ledgerDeprecations}).
   */
  readonly assertions?: readonly string[];
}

/** One template's result as the check reads it. */
export interface CheckedTemplate {
  readonly outcome: CheckedOutcome;
  /** The ids of its assertions that failed or were blocked; absent when the
   *  report does not carry them (JUnit). */
  readonly failing?: readonly string[];
}

/** The ids of the assertions that failed or were blocked, sorted. */
export function failingAssertionIds(
  assertions: ReadonlyArray<{ readonly id: string; readonly status: string }>,
): string[] {
  return [
    ...new Set(
      assertions
        .filter((a) => a.status === "failed" || a.status === "blocked")
        .map((a) => a.id),
    ),
  ].sort();
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** One line per entry that matches any failure of its template (no
 *  `assertions`): still accepted, but it can hide a new failure. */
export function ledgerDeprecations(ledger: readonly Deviation[]): string[] {
  return ledger
    .filter((d) => d.expected !== "SKIP" && d.assertions === undefined)
    .map(
      (d) =>
        `${d.template} (${d.ocpp}): the entry has no "assertions", so any ${d.expected} of the template matches it; list the ids of the assertions that fail (an entry without them is deprecated)`,
    );
}

/** A ledger or report that cannot be used (exit 2), as opposed to a failed check. */
export class LedgerError extends Error {}

const ENTRY_KEYS = new Set([
  "template",
  "ocpp",
  "expected",
  "reason",
  "link",
  "assertions",
]);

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
    const assertions = assertionIds(raw.assertions, where, expected);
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
      ...(assertions === undefined ? {} : { assertions }),
    });
  });
  return out;
}

/** A ledger entry's `assertions`: a non-empty list of distinct non-empty
 *  strings, for a FAIL or WARN only. */
function assertionIds(
  value: unknown,
  where: string,
  expected: string,
): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (expected === "SKIP") {
    throw new LedgerError(
      `${where}: "assertions" is for FAIL and WARN (a SKIP has no failing assertion)`,
    );
  }
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((id) => typeof id === "string" && id.trim() !== "")
  ) {
    throw new LedgerError(
      `${where}: "assertions" must be a non-empty list of assertion ids`,
    );
  }
  const ids = value as string[];
  if (new Set(ids).size !== ids.length) {
    throw new LedgerError(`${where}: "assertions" lists an id twice`);
  }
  return [...ids].sort();
}

export interface CheckResult {
  /** Fail the job. */
  readonly failures: string[];
  /** Listed deviations that now pass: remove the entry. */
  readonly stale: Deviation[];
  readonly checked: number;
}

export function check(
  actual: ReadonlyMap<string, CheckedOutcome | CheckedTemplate>,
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
  for (const [id, value] of actual) {
    const { outcome: got, failing } =
      typeof value === "string"
        ? { outcome: value, failing: undefined }
        : value;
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
    } else if (entry.assertions !== undefined) {
      if (failing === undefined) {
        failures.push(
          `${id}: the ledger lists the failing assertions, and this report does not carry them (read the --json report)`,
        );
      } else if (!sameIds(failing, entry.assertions)) {
        failures.push(
          `${id}: ${got} with failing assertions ${describeIds(failing)}, the ledger lists ${describeIds(entry.assertions)}`,
        );
      }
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

/** What a ledger entry adds to a template result it matched. */
export interface DeviationNote {
  readonly expected: (typeof DEVIATION_OUTCOMES)[number];
  readonly reason: string;
  readonly link?: string;
}

/** A listed deviation whose template now passes: the entry can go. */
export interface StaleDeviation extends DeviationNote {
  readonly template: string;
}

/** The ledger entries that apply to one run: its OCPP version, by template id. */
export function entriesFor(
  ledger: readonly Deviation[],
  ocpp: string,
): ReadonlyMap<string, Deviation> {
  return new Map(
    ledger.filter((d) => d.ocpp === ocpp).map((d) => [d.template, d]),
  );
}

const describeIds = (ids: readonly string[]): string =>
  ids.length === 0 ? "none" : `[${ids.join(", ")}]`;

export type Judgement =
  /** Ends as listed: a known deviation, the run does not fail for it. */
  | { readonly kind: "known"; readonly note: DeviationNote }
  /** Listed, but it passes now: the entry is stale. */
  | { readonly kind: "stale"; readonly stale: StaleDeviation }
  /** Listed with another outcome than the one it ended with: still a failure. */
  | { readonly kind: "mismatch"; readonly expected: Deviation["expected"] }
  /** Ends with the listed outcome, but other assertions fail than the listed
   *  ones: still a failure. */
  | {
      readonly kind: "assertionMismatch";
      readonly listed: readonly string[];
      readonly failing: readonly string[];
      /** One line for a reason. */
      readonly message: string;
    }
  | { readonly kind: "unlisted" };

/** How one template's outcome relates to its ledger entry, if it has one.
 *  `failing`: the ids of the assertions that failed (`failingAssertionIds`),
 *  checked against an entry that lists them. */
export function judge(
  got: CheckedOutcome,
  entry: Deviation | undefined,
  failing: readonly string[] = [],
): Judgement {
  if (entry === undefined) return { kind: "unlisted" };
  const note: DeviationNote = {
    expected: entry.expected,
    reason: entry.reason,
    ...(entry.link === undefined ? {} : { link: entry.link }),
  };
  if (got === "PASS") {
    return { kind: "stale", stale: { template: entry.template, ...note } };
  }
  if (got !== entry.expected) {
    return { kind: "mismatch", expected: entry.expected };
  }
  const sorted = [...new Set(failing)].sort();
  if (entry.assertions !== undefined && !sameIds(sorted, entry.assertions)) {
    return {
      kind: "assertionMismatch",
      listed: entry.assertions,
      failing: sorted,
      message: `the ledger lists failing assertions ${describeIds(entry.assertions)}, the run failed ${describeIds(sorted)}`,
    };
  }
  return { kind: "known", note };
}

/** Why `--fail-on-stale-deviation` made the exit status 1, or undefined. */
export function staleDeviationReason(
  stale: readonly StaleDeviation[] | undefined,
  failOnStale: boolean | undefined,
): string | undefined {
  if (failOnStale !== true || stale === undefined || stale.length === 0) {
    return undefined;
  }
  return `--fail-on-stale-deviation: ${stale.length} listed deviation(s) now pass (${stale.map((s) => s.template).join(", ")}), so the exit status is 1: remove the entries`;
}
