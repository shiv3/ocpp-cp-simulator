/** Argument parser for `ocpp-cp-sim trace to-scenario` (#1618); a pure function. */
export interface TraceToScenarioArgs {
  /** Trace file; "-" reads stdin. */
  readonly file: string;
  readonly cpId?: string;
  readonly connectorId?: number;
  readonly maxGapSeconds?: number;
  /** Scenario file to write; stdout when absent. */
  readonly output?: string;
  /** Print the report as one JSON object on stderr instead of text. */
  readonly json: boolean;
}

export type TraceToScenarioParseResult =
  { ok: true; args: TraceToScenarioArgs } | { ok: false; message: string };

export const TRACE_TO_SCENARIO_USAGE =
  "Usage: ocpp-cp-sim trace to-scenario <trace.jsonl | -> [--cp-id <id>] [--connector <n>]\n" +
  "         [--max-gap <seconds>] [--output <scenario.json>] [--json]";

const fail = (message: string): TraceToScenarioParseResult => ({
  ok: false,
  message: `Error: ${message}\n${TRACE_TO_SCENARIO_USAGE}`,
});

export function parseTraceToScenarioArgs(
  argv: readonly string[],
): TraceToScenarioParseResult {
  let file: string | undefined;
  let cpId: string | undefined;
  let connectorId: number | undefined;
  let maxGapSeconds: number | undefined;
  let output: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string | undefined => {
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith("--") && v.length > 2))
        return undefined;
      i++;
      return v;
    };
    if (arg === "--help" || arg === "-h") {
      return { ok: false, message: TRACE_TO_SCENARIO_USAGE };
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--cp-id") {
      cpId = value();
      if (cpId === undefined) return fail("--cp-id needs a charge point id");
    } else if (arg === "--output" || arg === "-o") {
      output = value();
      if (!output) return fail("--output needs a file path");
    } else if (arg === "--connector") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1)
        return fail("--connector must be an integer >= 1");
      connectorId = n;
    } else if (arg === "--max-gap") {
      const n = Number(value());
      if (!Number.isFinite(n) || n < 0)
        return fail("--max-gap must be seconds >= 0");
      maxGapSeconds = n;
    } else if (arg.startsWith("--")) {
      return fail(`unknown option ${arg}`);
    } else if (file === undefined) {
      file = arg;
    } else {
      return fail(`unexpected argument ${arg}`);
    }
  }
  if (file === undefined)
    return fail("a trace file is required (or - for stdin)");
  return {
    ok: true,
    args: {
      file,
      ...(cpId !== undefined ? { cpId } : {}),
      ...(connectorId !== undefined ? { connectorId } : {}),
      ...(maxGapSeconds !== undefined ? { maxGapSeconds } : {}),
      ...(output !== undefined ? { output } : {}),
      json,
    },
  };
}
