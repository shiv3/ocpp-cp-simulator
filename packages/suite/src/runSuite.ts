import {
  SetupError,
  type RunResult,
  type StationDriver,
  type SuiteOcppVersion,
  type TemplateInfo,
} from "./driver";
import { awaitRegistration, type GateOptions } from "./gate";
import { isNotPassed, outcomeOf, type Outcome } from "./outcome";
import { scrubUrlCredentials } from "./redact";
import { selectTemplates } from "./select";

/** The record of one template in a suite run. */
export interface TemplateResult {
  readonly templateId: string;
  readonly outcome: Outcome;
  /** Why FAIL / WARN / SKIP; absent on PASS. */
  readonly reason?: string;
  readonly durationMs: number;
  /** The run record; absent for a template that never ran (SKIP before run). */
  readonly run?: RunResult;
}

export interface SuiteSummary {
  readonly pass: number;
  readonly fail: number;
  readonly warn: number;
  readonly skip: number;
}

export interface SuiteResult {
  readonly version: SuiteOcppVersion;
  /** The CSMS URL as shown to people: credentials removed. */
  readonly csms: string;
  readonly summary: SuiteSummary;
  readonly results: readonly TemplateResult[];
  /** Why the run could not be completed (exit code 2). Results stay. */
  readonly setupError?: string;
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
  /** Cap per template, milliseconds. Default 120 000. */
  readonly templateTimeoutMs?: number;
  /** How long closing a station may take, milliseconds. Default 10 000. */
  readonly closeTimeoutMs?: number;
  /** Time the driver gets beyond the cap to answer on its own. Default 5 000. */
  readonly driverGraceMs?: number;
  readonly gate?: GateOptions;
  readonly prerequisite?: Prerequisite;
  /** Called after each template, for progress output. */
  readonly onResult?: (result: TemplateResult) => void;
}

export const DEFAULT_TEMPLATE_TIMEOUT_MS = 120_000;
/** Time the driver gets, beyond the cap it was told, to answer by itself. */
const DRIVER_GRACE_MS = 5_000;

/** 0 no template failed, 1 at least one failed, 2 the run was not completed. */
export function exitCodeOf(result: SuiteResult): 0 | 1 | 2 {
  if (result.setupError !== undefined) return 2;
  return result.summary.fail > 0 ? 1 : 0;
}

function summarize(results: readonly TemplateResult[]): SuiteSummary {
  const count = (o: Outcome): number =>
    results.filter((r) => r.outcome === o).length;
  return {
    pass: count("PASS"),
    fail: count("FAIL"),
    warn: count("WARN"),
    skip: count("SKIP"),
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
  const finish = (setupError?: string): SuiteResult => ({
    version: options.version,
    csms,
    summary: summarize(results),
    results,
    ...(setupError === undefined ? {} : { setupError }),
  });
  const record = (result: TemplateResult): void => {
    results.push(result);
    options.onResult?.(result);
  };

  let selected: TemplateInfo[];
  try {
    selected = selectTemplates(await options.driver.listTemplates(), options);
  } catch (err) {
    return finish(`cannot list the templates: ${messageOf(err)}`);
  }
  if (selected.length === 0) {
    return finish("no template selected for this version and filter");
  }

  const timeoutMs = options.templateTimeoutMs ?? DEFAULT_TEMPLATE_TIMEOUT_MS;
  const closeTimeoutMs = options.closeTimeoutMs ?? 10_000;

  for (const template of selected) {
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

    let station;
    try {
      station = await options.driver.open();
    } catch (err) {
      return finish(`cannot reach the CSMS: ${messageOf(err)}`);
    }
    try {
      await awaitRegistration(station, options.gate);
      const started = Date.now();
      try {
        const run = await withCap(
          station.runTemplate(template.id, { timeoutMs }),
          timeoutMs + (options.driverGraceMs ?? DRIVER_GRACE_MS),
          () => null,
        );
        if (run === null) {
          record({
            templateId: template.id,
            outcome: "FAIL",
            reason: `timed out after ${Math.round(timeoutMs / 1000)} s`,
            durationMs: Date.now() - started,
          });
        } else {
          const { outcome, reason } = outcomeOf(run);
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
    } catch (err) {
      if (err instanceof SetupError) return finish(messageOf(err));
      return finish(`setup failed: ${messageOf(err)}`);
    } finally {
      await withCap(
        station.close().catch(() => undefined),
        closeTimeoutMs,
        () => undefined,
      );
    }
  }
  return finish();
}

/** The not-passed assertions of a result, for the summary and the JSON. */
export function problemAssertions(result: TemplateResult) {
  return (result.run?.assertions ?? []).filter(isNotPassed);
}
