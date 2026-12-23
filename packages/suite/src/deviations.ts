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
}

/** A ledger or report that cannot be used (exit 2), as opposed to a failed check. */
export class LedgerError extends Error {}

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
  actual: ReadonlyMap<string, CheckedOutcome>,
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

export type Judgement =
  /** Ends as listed: a known deviation, the run does not fail for it. */
  | { readonly kind: "known"; readonly note: DeviationNote }
  /** Listed, but it passes now: the entry is stale. */
  | { readonly kind: "stale"; readonly stale: StaleDeviation }
  /** Listed with another outcome than the one it ended with: still a failure. */
  | { readonly kind: "mismatch"; readonly expected: Deviation["expected"] }
  | { readonly kind: "unlisted" };

/** How one template's outcome relates to its ledger entry, if it has one. */
export function judge(
  got: CheckedOutcome,
  entry: Deviation | undefined,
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
  return got === entry.expected
    ? { kind: "known", note }
    : { kind: "mismatch", expected: entry.expected };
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
