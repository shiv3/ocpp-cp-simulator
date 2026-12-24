import {
  SetupError,
  type RunResult,
  type Station,
  type StationDriver,
  type SuiteOcppVersion,
  type SuiteValidationMode,
  type TemplateInfo,
} from "./driver";
import {
  entriesFor,
  failingAssertionIds,
  judge,
  staleDeviationReason,
  type Deviation,
  type DeviationNote,
  type StaleDeviation,
} from "./deviations";
import { awaitRegistration, type GateOptions } from "./gate";
import { isNotPassed, outcomeOf, type Outcome } from "./outcome";
import { scrubUrlCredentials } from "./redact";
import { selectTemplates, unmatchedFilters, versionLabel } from "./select";

/**
 * The outcome of a template in a run: the four of `outcomeOf`, and KNOWN for a
 * template that ended as the known-deviations ledger lists it.
 */
export type ResultOutcome = Outcome | "KNOWN";

/** The record of one template in a suite run. */
export interface TemplateResult {
  readonly templateId: string;
  readonly outcome: ResultOutcome;
  /** Why FAIL / WARN / SKIP / KNOWN; absent on PASS. */
  readonly reason?: string;
  readonly durationMs: number;
  /** Specification requirement ids the template checks; absent when none. */
  readonly specRefs?: readonly string[];
  /** KNOWN only: the ledger entry; `expected` is the outcome the template really had. */
  readonly deviation?: DeviationNote;
  /** The run record; absent for a template that never ran (SKIP before run). */
  readonly run?: RunResult;
  /** The runner's own cap ended the template (no run record then). */
  readonly timedOut?: true;
}

export interface SuiteSummary {
  readonly pass: number;
  readonly fail: number;
  readonly warn: number;
  readonly skip: number;
  /** Only in a run given a ledger: templates that ended as the ledger lists. */
  readonly known?: number;
}

export interface SuiteResult {
  /** A wire name such as `OCPP-1.6J`; a single scenario report may carry any. */
  readonly version: SuiteOcppVersion | (string & Record<never, never>);
  /** The CSMS URL as shown to people: credentials removed. */
  readonly csms: string;
  readonly summary: SuiteSummary;
  readonly results: readonly TemplateResult[];
  /** Why the run could not be completed (exit code 2). Results stay. */
  readonly setupError?: string;
  /** `--fail-on-skip`: a skipped template makes the exit status 1. */
  readonly failOnSkip?: boolean;
  /** Only in a run given a ledger: listed deviations whose template now passes. */
  readonly staleDeviations?: readonly StaleDeviation[];
  /** `--fail-on-stale-deviation`: a stale deviation makes the exit status 1. */
  readonly failOnStaleDeviation?: boolean;
}

/** Why `--fail-on-skip` made the exit status 1, or undefined when it did not. */
export function failOnSkipReason(result: SuiteResult): string | undefined {
  if (result.failOnSkip !== true || result.summary.skip === 0) return undefined;
  return `--fail-on-skip: ${result.summary.skip} of ${result.results.length} templates were skipped, so the exit status is 1`;
}

/**
 * Extension point for #1166: decides before a station is opened whether a
 * template cannot run for lack of a profile key or a trigger hook. Returns the
 * reason to SKIP with, or undefined to run.
 */
export type Prerequisite = (template: TemplateInfo) => string | undefined;

export interface RunSuiteOptions {
  readonly driver: StationDriver;
  readonly version: SuiteOcppVersion;
  /** The CSMS URL; credentials in it are removed from the result. */
  readonly csms: string;
  readonly select?: readonly string[];
  readonly tags?: readonly string[];
  /** `--exclude`: drop templates matching any value (rules of `select`). */
  readonly exclude?: readonly string[];
  /** Cap per template, milliseconds. Default 120 000. */
  readonly templateTimeoutMs?: number;
  /** How long closing a station may take, milliseconds. Default 10 000. */
  readonly closeTimeoutMs?: number;
  /** Time the driver gets beyond the cap to answer on its own. Default 5 000. */
  readonly driverGraceMs?: number;
  readonly gate?: GateOptions;
  /** Aborting it stops the run: the template running is stopped, its station closed, the results so far kept, exit code 2. */
  readonly signal?: AbortSignal;
  readonly prerequisite?: Prerequisite;
  /**
   * How a CSMS answer that breaks the protocol counts (#1167): `failing`
   * (default here) FAILs the template, `warning` (`--lenient`) makes it a WARN.
   */
  readonly validateResponses?: SuiteValidationMode;
  /** `--fail-on-skip` (#1166): a skipped template makes the exit status 1. */
  readonly failOnSkip?: boolean;
  /**
   * The known-deviations ledger (`--deviations`). A template that ends as its
   * entry lists becomes KNOWN and does not fail the run; entries of another
   * OCPP version, or of a template this run did not select, are ignored.
   */
  readonly deviations?: readonly Deviation[];
  /** `--fail-on-stale-deviation`: a listed template that now passes exits 1. */
  readonly failOnStaleDeviation?: boolean;
  /** Called after each template, for progress output. */
  readonly onResult?: (result: TemplateResult) => void;
}

export const DEFAULT_TEMPLATE_TIMEOUT_MS = 120_000;
/** Time the driver gets, beyond the cap it was told, to answer by itself. */
const DRIVER_GRACE_MS = 5_000;

/** 0 no template failed, 1 at least one failed, 2 the run was not completed. */
export function exitCodeOf(result: SuiteResult): 0 | 1 | 2 {
  if (result.setupError !== undefined || result.results.length === 0) return 2;
  if (result.summary.fail > 0) return 1;
  if (failOnSkipReason(result) !== undefined) return 1;
  return staleDeviationReason(
    result.staleDeviations,
    result.failOnStaleDeviation,
  ) === undefined
    ? 0
    : 1;
}

function summarize(
  results: readonly TemplateResult[],
  withKnown: boolean,
): SuiteSummary {
  const count = (o: ResultOutcome): number =>
    results.filter((r) => r.outcome === o).length;
  return {
    pass: count("PASS"),
    fail: count("FAIL"),
    warn: count("WARN"),
    skip: count("SKIP"),
    ...(withKnown ? { known: count("KNOWN") } : {}),
  };
}

function messageOf(err: unknown): string {
  return scrubUrlCredentials(err instanceof Error ? err.message : String(err));
}

/** Resolves with the promise, or with `onTimeout` after `ms`; never hangs. */
function withCap<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(onTimeout()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Runs the selected templates one after the other, each on a fresh station.
 * Never throws: a condition that stops the run ends up in `setupError`, with
 * the results gathered before it.
 */
export async function runSuite(options: RunSuiteOptions): Promise<SuiteResult> {
  const results: TemplateResult[] = [];
  const csms = scrubUrlCredentials(options.csms);
  const ledger =
    options.deviations === undefined
      ? undefined
      : entriesFor(options.deviations, versionLabel(options.version));
  const stale: StaleDeviation[] = [];
  const finish = (setupError?: string): SuiteResult => ({
    version: options.version,
    csms,
    summary: summarize(results, ledger !== undefined),
    results,
    ...(setupError === undefined ? {} : { setupError }),
    ...(options.failOnSkip === true ? { failOnSkip: true } : {}),
    ...(ledger === undefined ? {} : { staleDeviations: stale }),
    ...(ledger !== undefined && options.failOnStaleDeviation === true
      ? { failOnStaleDeviation: true }
      : {}),
  });
  /** Holds a result against the ledger: KNOWN, stale (noted) or a failure that says so. */
  const judged = (r: TemplateResult): TemplateResult => {
    if (r.outcome === "KNOWN") return r;
    const j = judge(
      r.outcome,
      ledger?.get(r.templateId),
      failingAssertionIds(r.run?.assertions ?? []),
    );
    switch (j.kind) {
      case "known":
        return { ...r, outcome: "KNOWN", deviation: j.note };
      case "stale":
        stale.push(j.stale);
        return r;
      case "mismatch":
        return {
          ...r,
          reason: `${r.reason ?? r.outcome} (the ledger lists ${j.expected} for it, not ${r.outcome})`,
        };
      case "assertionMismatch":
        return { ...r, reason: `${r.reason ?? r.outcome} (${j.message})` };
      default:
        return r;
    }
  };
  const specRefsById = new Map<string, readonly string[]>();
  const record = (raw: TemplateResult): void => {
    const refs = specRefsById.get(raw.templateId);
    const withRefs =
      refs === undefined || refs.length === 0
        ? raw
        : { ...raw, specRefs: refs };
    const result = ledger === undefined ? withRefs : judged(withRefs);
    results.push(result);
    options.onResult?.(result);
  };

  let selected: TemplateInfo[];
  try {
    const all = await options.driver.listTemplates();
    for (const t of all) {
      if (t.specRefs !== undefined) specRefsById.set(t.id, t.specRefs);
    }
    const unmatched = unmatchedFilters(all, options);
    if (unmatched.length > 0) {
      return finish(
        `${unmatched.join(", ")} matches no template written for ${options.version}`,
      );
    }
    selected = selectTemplates(all, options);
  } catch (err) {
    return finish(`cannot list the templates: ${messageOf(err)}`);
  }
  if (selected.length === 0) {
    return finish("no template selected for this version and filter");
  }

  const timeoutMs = options.templateTimeoutMs ?? DEFAULT_TEMPLATE_TIMEOUT_MS;
  const closeTimeoutMs = options.closeTimeoutMs ?? 10_000;
  const interrupted = new Promise<"interrupted">((resolve) => {
    const signal = options.signal;
    if (!signal) return;
    if (signal.aborted) resolve("interrupted");
    else
      signal.addEventListener("abort", () => resolve("interrupted"), {
        once: true,
      });
  });
  const interruptMessage = (id?: string): string =>
    `interrupted${id === undefined ? "" : ` while running ${id}`}; the results so far are kept`;

  for (const template of selected) {
    if (options.signal?.aborted) return finish(interruptMessage());
    const skipReason =
      template.assertionCount === 0
        ? "no assertions"
        : options.prerequisite?.(template);
    if (skipReason !== undefined) {
      record({
        templateId: template.id,
        outcome: "SKIP",
        reason: skipReason,
        durationMs: 0,
      });
      continue;
    }

    let station: Station | undefined;
    const closeStation = async (): Promise<void> => {
      const s = station;
      station = undefined;
      if (s) {
        await withCap(
          s.close().catch(() => undefined),
          closeTimeoutMs,
          () => undefined,
        );
      }
    };
    const work = async (): Promise<string | undefined> => {
      try {
        station = await options.driver.open();
      } catch (err) {
        return `cannot reach the CSMS: ${messageOf(err)}`;
      }
      try {
        await awaitRegistration(station, options.gate);
        const started = Date.now();
        try {
          const run = await withCap(
            station.runTemplate(template.id, {
              timeoutMs,
              validateResponses: options.validateResponses ?? "failing",
            }),
            timeoutMs + (options.driverGraceMs ?? DRIVER_GRACE_MS),
            () => null,
          );
          if (run === null) {
            record({
              templateId: template.id,
              outcome: "FAIL",
              reason: `timed out after ${Math.round(timeoutMs / 1000)} s`,
              durationMs: Date.now() - started,
              timedOut: true,
            });
          } else {
            const { outcome, reason } = outcomeOf(run, { timeoutMs });
            record({
              templateId: template.id,
              outcome,
              ...(reason === undefined ? {} : { reason }),
              durationMs: run.durationMs,
              run,
            });
          }
        } catch (err) {
          record({
            templateId: template.id,
            outcome: "FAIL",
            reason: `the run failed: ${messageOf(err)}`,
            durationMs: Date.now() - started,
          });
        }
        return undefined;
      } catch (err) {
        return err instanceof SetupError
          ? messageOf(err)
          : `setup failed: ${messageOf(err)}`;
      } finally {
        await closeStation();
      }
    };
    const pending = work();
    const first = await Promise.race([pending, interrupted]);
    if (first === "interrupted") {
      // Stop what is running and drop the station; the unfinished template
      // leaves no result, the run is reported as not completed.
      pending.catch(() => undefined);
      await closeStation();
      return finish(interruptMessage(template.id));
    }
    if (first !== undefined) return finish(first);
  }
  if (
    results.every(
      (r) =>
        (r.outcome === "KNOWN" ? r.deviation?.expected : r.outcome) === "SKIP",
    )
  ) {
    return finish(
      "no template was evaluated: every selected template was skipped",
    );
  }
  return finish();
}

/** The not-passed assertions of a result, for the summary and the JSON. */
export function problemAssertions(result: TemplateResult) {
  return (result.run?.assertions ?? []).filter(isNotPassed);
}

/** How much of the selected set a run did not evaluate (#1166). */
export interface SkipReport {
  readonly total: number;
  readonly skipped: number;
  /** Skipped templates grouped by reason, largest group first. */
  readonly reasons: ReadonlyArray<{ reason: string; count: number }>;
}

/** Counts the SKIP results, so a run that tested little is not read as full. */
export function skipReport(result: SuiteResult): SkipReport {
  const groups = new Map<string, number>();
  let skipped = 0;
  for (const r of result.results) {
    if (r.outcome !== "SKIP") continue;
    skipped += 1;
    const reason = r.reason ?? "skipped";
    groups.set(reason, (groups.get(reason) ?? 0) + 1);
  }
  return {
    total: result.results.length,
    skipped,
    reasons: [...groups]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count),
  };
}
