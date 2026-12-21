import { runSuite, exitCodeOf } from "@ocpp-cp-simulator/suite/runSuite";
import {
  formatJson,
  formatResultLine,
  formatSummary,
} from "@ocpp-cp-simulator/suite/format";
import { scrubUrlCredentials } from "@ocpp-cp-simulator/suite/redact";
import type { StationDriver } from "@ocpp-cp-simulator/suite/driver";
import type { GateOptions } from "@ocpp-cp-simulator/suite/gate";
import { createInProcessDriver } from "./inProcessDriver";
import { parseSuiteArgs, SUITE_USAGE } from "./parseSuiteArgs";

export interface SuiteCommandDeps {
  /** Replaceable for tests; the in-process driver by default. */
  readonly driverFor?: (
    options: import("../types").CLIOptions,
  ) => StationDriver;
  readonly gate?: GateOptions;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
}

/**
 * `ocpp-cp-sim suite run` (#1164): the bundled templates against one CSMS.
 * Exit status: 0 no template failed, 1 at least one failed, 2 the run could
 * not be completed (setup error, bad arguments, nothing selected). Partial
 * results are printed even then.
 */
export async function runSuiteCommand(
  argv: readonly string[],
  deps: SuiteCommandDeps = {},
): Promise<number> {
  const out = deps.stdout ?? ((t: string) => void process.stdout.write(t));
  const err = deps.stderr ?? ((t: string) => void process.stderr.write(t));
  if (argv[0] !== "run") {
    err(
      argv[0] === undefined
        ? SUITE_USAGE
        : `Unknown suite command: ${argv[0]}\n${SUITE_USAGE}`,
    );
    return argv[0] === undefined ? 2 : 2;
  }
  const parsed = parseSuiteArgs(argv.slice(1));
  if (!parsed.ok) {
    if (parsed.help) {
      out(parsed.message);
      return 0;
    }
    err(`${scrubUrlCredentials(parsed.message)}\n`);
    return 2;
  }
  const { args } = parsed;
  const restoreLogs = routeStationLogs(args.options.logLevel ?? "warn");
  try {
    const driver = (deps.driverFor ?? createInProcessDriver)(args.options);
    const result = await runSuite({
      driver,
      version: args.version,
      csms: args.options.wsUrl,
      select: args.select,
      tags: args.tags,
      templateTimeoutMs: args.templateTimeoutMs,
      ...(deps.gate ? { gate: deps.gate } : {}),
      ...(args.json
        ? {}
        : { onResult: (r) => out(`${formatResultLine(r)}\n`) }),
    });
    out(args.json ? formatJson(result) : `${formatSummary(result)}\n`);
    return exitCodeOf(result);
  } finally {
    restoreLogs();
  }
}

type Level = "debug" | "info" | "warn" | "error";
const LEVELS: readonly Level[] = ["debug", "info", "warn", "error"];

/**
 * Station log lines go to stderr, from `level` up, so stdout carries only the
 * result. Restores the console when the run is over.
 */
function routeStationLogs(level: Level): () => void {
  const saved = {
    log: console.log,
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const toStderr = saved.error.bind(console);
  const threshold = LEVELS.indexOf(level);
  const gated =
    (rank: number) =>
    (...args: unknown[]): void => {
      if (rank >= threshold) toStderr(...args);
    };
  console.log = gated(LEVELS.indexOf("info"));
  console.debug = gated(0);
  console.info = gated(1);
  console.warn = gated(2);
  console.error = gated(3);
  return () => {
    Object.assign(console, saved);
  };
}
