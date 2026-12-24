import {
  runSuite,
  exitCodeOf,
  type SuiteResult,
} from "@ocpp-cp-simulator/suite/runSuite";
import {
  formatJson,
  formatResultLine,
  formatSummary,
} from "@ocpp-cp-simulator/suite/format";
import { toHtml } from "@ocpp-cp-simulator/suite/html";
import { toJunit } from "@ocpp-cp-simulator/suite/junit";
import { toMarkdown } from "@ocpp-cp-simulator/suite/markdown";
import {
  createRedactor,
  scrubUrlCredentials,
  type Redactor,
} from "@ocpp-cp-simulator/suite/redact";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  profilePrerequisite,
  profileSecrets,
} from "@ocpp-cp-simulator/suite/profile";
import {
  applyProfile,
  hookRunnerFor,
  ledgerPath,
  loadLedgerFile,
  loadProfileFile,
} from "./profileSetup";
import {
  ledgerDeprecations,
  type Deviation,
} from "@ocpp-cp-simulator/suite/deviations";
import { secretsOf } from "./secrets";
import { escapeControl } from "@ocpp-cp-simulator/suite/terminal";
import type { Profile } from "@ocpp-cp-simulator/suite/profile";
import type { StationDriver } from "@ocpp-cp-simulator/suite/driver";
import type { GateOptions } from "@ocpp-cp-simulator/suite/gate";
import { createInProcessDriver, type DriverExtras } from "./inProcessDriver";
import { runSuiteList } from "./listCommand";
import { parseSuiteArgs, SUITE_USAGE } from "./parseSuiteArgs";

export interface SuiteCommandDeps {
  /** Replaceable for tests; the in-process driver by default. */
  readonly driverFor?: (
    options: import("../types").CLIOptions,
    extras: DriverExtras,
  ) => StationDriver;
  readonly gate?: GateOptions;
  /** Where SIGINT / SIGTERM come from; `process` by default. */
  readonly signals?: SignalSource;
  /** What a second signal calls; `process.exit` by default. */
  readonly exit?: (code: number) => void;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
}

export interface SignalSource {
  on(signal: "SIGINT" | "SIGTERM" | "SIGHUP", handler: () => void): unknown;
  off(signal: "SIGINT" | "SIGTERM" | "SIGHUP", handler: () => void): unknown;
}

/** Resolves once what was written to the stream has left the process. */
function drained(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    stream.write("", () => resolve());
  });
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
  if (argv[0] === "list")
    return runSuiteList(argv.slice(1), { stdout: out, stderr: err });
  if (argv[0] !== "run") {
    err(
      argv[0] === undefined
        ? SUITE_USAGE
        : `Unknown suite command: ${escapeControl(argv[0])}\n${SUITE_USAGE}`,
    );
    return 2;
  }
  const parsed = parseSuiteArgs(argv.slice(1));
  if (!parsed.ok) {
    if (parsed.help) {
      out(parsed.message);
      return 0;
    }
    err(`${escapeControl(createRedactor()(parsed.message))}\n`);
    return 2;
  }
  let { args } = parsed;
  // The profile is read and checked before anything connects.
  let profile: Profile | undefined;
  if (args.profileFile !== undefined) {
    const loaded = loadProfileFile(args.profileFile);
    if (!loaded.ok) {
      // Already escaped line by line, so its line breaks stay.
      err(`${loaded.message}\n`);
      return 2;
    }
    const applied = applyProfile(args, loaded.profile);
    if (!applied.ok) {
      err(`${escapeControl(applied.message)}\n`);
      return 2;
    }
    profile = loaded.profile;
    args = {
      ...args,
      options: applied.options,
      templateTimeoutMs: applied.templateTimeoutMs,
    };
    for (const w of loaded.warnings) err(`Warning: ${escapeControl(w)}\n`);
  }
  // The ledger is read and checked before anything connects, too.
  let ledger: readonly Deviation[] | undefined;
  const ledgerFile = ledgerPath(args, profile);
  if (ledgerFile !== undefined) {
    const loaded = loadLedgerFile(ledgerFile);
    if (!loaded.ok) {
      err(`${loaded.message}\n`);
      return 2;
    }
    ledger = loaded.ledger;
    for (const w of ledgerDeprecations(ledger)) {
      err(`Warning: ${escapeControl(w)}\n`);
    }
  }
  const failOnStale =
    args.failOnStaleDeviation || profile?.fail_on_stale_deviation === true;
  if (failOnStale && ledger === undefined) {
    err(
      "Error: --fail-on-stale-deviation (or fail_on_stale_deviation) needs a ledger: give --deviations or a deviations path in the profile\n",
    );
    return 2;
  }
  const redact = createRedactor([
    ...secretsOf(args.options),
    ...(profile ? profileSecrets(profile, process.env) : []),
  ]);
  // A report that cannot be written is found out now, not after the run. The
  // file is replaced at once by a valid report that says the run did not
  // finish, so a run that is killed leaves that and never the green report of
  // an earlier run.
  const unfinished: SuiteResult = {
    version: args.version,
    csms: scrubUrlCredentials(args.options.wsUrl),
    summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
    results: [],
    setupError: "The run did not finish (it was interrupted or is still going)",
  };
  for (const [file, render] of [
    [args.junitFile, () => toJunit(unfinished, redact)],
    [args.htmlFile, () => toHtml(unfinished, redact)],
    [args.summaryFile, () => toMarkdown(unfinished, redact)],
  ] as const) {
    if (file === undefined) continue;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, render());
    } catch (cause) {
      err(
        `${escapeControl(redact(`Error: cannot write ${file}: ${cause instanceof Error ? cause.message : String(cause)}`))}\n`,
      );
      return 2;
    }
  }
  const restoreLogs = routeStationLogs(args.options.logLevel ?? "warn", redact);
  // SIGINT / SIGTERM stop the template that is running, close its station,
  // keep the results so far and end the run with exit 2; a second signal ends
  // the process at once. SIGHUP (a closed terminal) does the same as SIGTERM:
  // hooks run in their own session and would not be hung up with it.
  const abort = new AbortController();
  const signals = deps.signals ?? process;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const onSignal = (name: "SIGINT" | "SIGTERM" | "SIGHUP") => (): void => {
    if (abort.signal.aborted) {
      exit(name === "SIGINT" ? 130 : name === "SIGHUP" ? 129 : 143);
    } else abort.abort();
  };
  const onInt = onSignal("SIGINT");
  const onTerm = onSignal("SIGTERM");
  const onHup = onSignal("SIGHUP");
  // Hooks run in this process only, and end with it: whatever is still running
  // when the run is stopped or finished is killed with its process group.
  const hooks = profile ? hookRunnerFor(profile, redact) : undefined;
  if (hooks) abort.signal.addEventListener("abort", () => hooks.killAll());
  signals.on("SIGINT", onInt);
  signals.on("SIGTERM", onTerm);
  signals.on("SIGHUP", onHup);
  try {
    const driver = (deps.driverFor ?? createInProcessDriver)(args.options, {
      signal: abort.signal,
      // Notes carry the cp id and CSMS-sent text: redacted and escaped like
      // every other line this command prints.
      note: (line) => err(`${escapeControl(redact(line))}\n`),
      ...(profile ? { profile } : {}),
      ...(hooks ? { hookRunner: hooks } : {}),
      ...(profile?.connector_id === undefined
        ? {}
        : { connectorId: profile.connector_id }),
    });
    const result = await runSuite({
      driver,
      version: args.version,
      csms: args.options.wsUrl,
      select: args.select,
      tags: args.tags,
      exclude: args.exclude,
      templateTimeoutMs: args.templateTimeoutMs,
      signal: abort.signal,
      validateResponses: args.lenient ? "warning" : "failing",
      ...(args.failOnSkip ? { failOnSkip: true } : {}),
      ...(ledger
        ? {
            deviations: ledger,
            ...(failOnStale ? { failOnStaleDeviation: true } : {}),
          }
        : {}),
      ...(profile ? { prerequisite: profilePrerequisite(profile) } : {}),
      ...(deps.gate ? { gate: deps.gate } : {}),
      ...(args.json
        ? {}
        : { onResult: (r) => out(`${formatResultLine(r, redact)}\n`) }),
    });
    out(
      args.json
        ? formatJson(result, redact)
        : `${formatSummary(result, redact)}\n`,
    );
    let code: number = exitCodeOf(result);
    // The reports are written even after a setup error: they hold what was
    // gathered. A report that cannot be written means the run did not end as
    // asked, which is exit 2. The exit code was decided above, on the real
    // result; redaction only changes the text of the reports.
    for (const [file, render] of [
      [args.junitFile, () => toJunit(result, redact)],
      [args.htmlFile, () => toHtml(result, redact)],
      [args.summaryFile, () => toMarkdown(result, redact)],
    ] as const) {
      if (file === undefined) continue;
      try {
        writeFileSync(file, render());
      } catch (cause) {
        err(
          `${escapeControl(redact(`Error: cannot write ${file}: ${cause instanceof Error ? cause.message : String(cause)}`))}\n`,
        );
        code = 2;
      }
    }
    // The caller ends the process right after: wait until a pipe has taken
    // everything, or a large --json object is cut off.
    if (!deps.stdout) await drained(process.stdout);
    if (!deps.stderr) await drained(process.stderr);
    return code;
  } finally {
    hooks?.killAll();
    signals.off("SIGINT", onInt);
    signals.off("SIGTERM", onTerm);
    signals.off("SIGHUP", onHup);
    restoreLogs();
  }
}

type Level = "debug" | "info" | "warn" | "error";
const LEVELS: readonly Level[] = ["debug", "info", "warn", "error"];

/**
 * Station log lines go to stderr, from `level` up, so stdout carries only the
 * result. Restores the console when the run is over.
 */
function routeStationLogs(level: Level, redact: Redactor): () => void {
  const saved = {
    log: console.log,
    debug: console.debug,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const rawStderr = saved.error.bind(console);
  // Log lines carry CSMS text: known secrets are removed, then control
  // characters and line breaks are made visible, so a line cannot forge
  // output or a workflow command.
  const toStderr = (...args: unknown[]): void =>
    rawStderr(...args.map((a) => escapeControl(redact(textOf(a)))));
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

/** A log argument as text: strings as they are, errors by their stack. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? value.message;
  if (value !== null && typeof value === "object") {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}
