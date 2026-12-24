/**
 * Argument parser for `ocpp-cp-sim trace check` (#1227). A pure function, like
 * parseAnalyzeArgs, so the flag edge cases are unit tested without a spawn.
 */
import {
  INVARIANT_IDS,
  type CheckOptions,
  type InvariantId,
} from "@ocpp-cp-simulator/trace/invariants/types";

export interface TraceCheckArgs {
  /** Trace file; "-" reads stdin. */
  readonly file: string;
  readonly json: boolean;
  readonly maxShown: number;
  readonly options: CheckOptions;
}

export type TraceCheckParseResult =
  { ok: true; args: TraceCheckArgs } | { ok: false; message: string };

export const TRACE_CHECK_USAGE =
  "Usage: ocpp-cp-sim trace check <trace.jsonl | -> [--json] [--only <id,...>]\n" +
  "         [--battery-capacity-wh <n>] [--max-power-w <n>] [--max-current-a <n>]\n" +
  "         [--nominal-voltage-v <n>] [--sample-interval-s <n>] [--sample-interval-tolerance-s <n>]\n" +
  "         [--energy-tolerance <f>] [--limit-tolerance <f>] [--electrical-tolerance <f>]\n" +
  "         [--power-factor-min <f>] [--charge-efficiency-min <f>] [--limit-grace-s <n>]\n" +
  "         [--ocpp-version 1.6|2.0.1|2.1] [--max-shown <n>]\n" +
  `Invariants: ${INVARIANT_IDS.join(", ")}`;

/** Numeric flags and the CheckOptions field each sets. */
const NUMBER_FLAGS: Readonly<Record<string, keyof CheckOptions>> = {
  "--battery-capacity-wh": "batteryCapacityWh",
  "--max-power-w": "maxPowerW",
  "--max-current-a": "maxCurrentA",
  "--nominal-voltage-v": "nominalVoltageV",
  "--sample-interval-s": "sampleIntervalS",
  "--sample-interval-tolerance-s": "sampleIntervalToleranceS",
  "--energy-tolerance": "energyTolerance",
  "--limit-tolerance": "limitTolerance",
  "--electrical-tolerance": "electricalTolerance",
  "--power-factor-min": "powerFactorMin",
  "--charge-efficiency-min": "chargeEfficiencyMin",
  "--limit-grace-s": "limitGraceS",
};

const fail = (message: string): TraceCheckParseResult => ({
  ok: false,
  message: `Error: ${message}\n${TRACE_CHECK_USAGE}`,
});

/** Parses the arguments after `trace check`. */
export function parseTraceCheckArgs(
  argv: readonly string[],
): TraceCheckParseResult {
  let file: string | undefined;
  let json = false;
  let maxShown = 20;
  const options: Record<string, unknown> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith("--") && v.length > 2))
        return undefined;
      i++;
      return v;
    };
    if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      return { ok: false, message: TRACE_CHECK_USAGE };
    } else if (arg === "--only") {
      const v = value();
      if (!v) return fail("--only needs a comma-separated list of invariants");
      const ids = v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const unknown = ids.filter(
        (id) => !(INVARIANT_IDS as readonly string[]).includes(id),
      );
      if (unknown.length > 0)
        return fail(`unknown invariant ${unknown.join(", ")}`);
      options.only = ids as InvariantId[];
    } else if (arg === "--ocpp-version") {
      const v = value();
      if (v !== "1.6" && v !== "2.0.1" && v !== "2.1")
        return fail("--ocpp-version must be 1.6, 2.0.1 or 2.1");
      options.ocppVersion = v;
    } else if (arg === "--max-shown") {
      const v = Number(value());
      if (!Number.isInteger(v) || v < 0)
        return fail("--max-shown must be an integer >= 0");
      maxShown = v;
    } else if (Object.hasOwn(NUMBER_FLAGS, arg)) {
      const raw = value();
      const v = Number(raw);
      if (raw === undefined || !Number.isFinite(v) || v < 0)
        return fail(`${arg} must be a number >= 0`);
      options[NUMBER_FLAGS[arg]] = v;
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
    args: { file, json, maxShown, options: options as CheckOptions },
  };
}
