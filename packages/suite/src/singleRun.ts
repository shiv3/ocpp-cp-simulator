import type { RunResult } from "./driver";
import { outcomeOf } from "./outcome";
import type { SuiteResult } from "./runSuite";

/**
 * One finished run as a suite of one template, so the same renderers can write
 * it (`scenario_report` with `format: "junit"`).
 */
export function suiteOfSingleRun(options: {
  /** The wire name of the version the run used, as it is. */
  readonly version: string;
  readonly templateId: string;
  readonly run: RunResult;
}): SuiteResult {
  const { outcome, reason } = outcomeOf(options.run);
  const count = (o: string): number => (outcome === o ? 1 : 0);
  return {
    version: options.version,
    csms: "",
    summary: {
      pass: count("PASS"),
      fail: count("FAIL"),
      warn: count("WARN"),
      skip: count("SKIP"),
    },
    results: [
      {
        templateId: options.templateId,
        outcome,
        ...(reason === undefined ? {} : { reason }),
        durationMs: options.run.durationMs,
        run: options.run,
      },
    ],
  };
}
