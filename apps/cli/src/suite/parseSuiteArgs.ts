import type { SuiteOcppVersion } from "@ocpp-cp-simulator/suite/driver";
import { DEFAULT_TEMPLATE_TIMEOUT_MS } from "@ocpp-cp-simulator/suite/runSuite";
import { parseArgs } from "../cli/parseArgs";
import type { CLIOptions } from "../types";

export interface SuiteArgs {
  readonly options: CLIOptions;
  readonly version: SuiteOcppVersion;
  readonly select: readonly string[];
  readonly tags: readonly string[];
  /** `--exclude <text>`: drop templates matching it (rules of `--select`). */
  readonly exclude: readonly string[];
  readonly templateTimeoutMs: number;
  readonly json: boolean;
  /** `--junit <file>` and `--html <file>` (#1165). */
  readonly junitFile?: string;
  /** `--summary <file>`: a Markdown summary for a GitHub step (#1171). */
  readonly summaryFile?: string;
  readonly htmlFile?: string;
  /** `--profile <file>` (#1166). */
  readonly profileFile?: string;
  /** `--lenient` (#1167): response violations are warnings, not failures. */
  readonly lenient: boolean;
  /** `--fail-on-skip`: a skipped template makes the exit status 1. */
  readonly failOnSkip: boolean;
  /** `--deviations <file>`: the known-deviations ledger (YAML or JSON). */
  readonly deviationsFile?: string;
  /** `--fail-on-stale-deviation`: a listed template that now passes exits 1. */
  readonly failOnStaleDeviation: boolean;
  /** The flags the command line named, so a profile never overrides one. */
  readonly explicit: ReadonlySet<string>;
}

export type ParsedSuiteArgs =
  | { readonly ok: true; readonly args: SuiteArgs }
  | { readonly ok: false; readonly message: string; readonly help?: boolean };

export const SUITE_USAGE = `Usage: ocpp-cp-sim suite run --ws-url <url> --cp-id <id> [--ocpp 1.6|2.0.1|2.1]
                            [--select <text>]... [--exclude <text>]...
                            [--tag <tag>]...
                            [--template-timeout <seconds>] [--json]
                            [--junit <file>] [--html <file>] [--summary <file>]
                            [--profile <file>] [--lenient] [--fail-on-skip]
                            [--deviations <file>] [--fail-on-stale-deviation]
                            [connection flags of a charge point]

Runs the bundled cert16-* / cert201-* templates (or the ones selected) against
one CSMS, each on a fresh station, and prints one outcome per template.

  --select <text>           keep templates whose id contains the text (repeatable);
                            =<id> matches the whole id, a * or ? makes a glob over it
  --exclude <text>          drop templates matching the text, same matching as --select
                            (repeatable); applies to the default set too
  --tag <tag>               keep templates carrying every given tag (repeatable)
  --ocpp <1.6|2.0.1|2.1>    OCPP version; same as --ocpp-version OCPP-1.6J|...
  --template-timeout <s>    cap per template, default ${DEFAULT_TEMPLATE_TIMEOUT_MS / 1000}
  --json                    print one JSON object instead of the table
  --profile <file>          run profile (YAML or JSON): station, id tokens, hooks
  --lenient                 a CSMS answer that breaks the protocol is a WARN, not a FAIL
  --fail-on-skip            exit 1 when any selected template was skipped (use it in CI)
  --deviations <file>       known-deviations ledger (YAML or JSON): a template that ends as
                            listed is KNOWN and does not fail the run
  --fail-on-stale-deviation exit 1 when a listed template now passes (remove its entry)
  --summary <file>          write a Markdown summary (counts, FAIL, WARN, SKIP) for a CI step
  --junit <file>            write a JUnit XML report
  --html <file>             write one self-contained HTML report
  --log-level <level>       station log lines on stderr, default warn

Exit status: 0 no template failed, 1 at least one failed (or was skipped, with
--fail-on-skip), 2 the run could not
be completed (setup error, bad arguments, nothing selected).

\`ocpp-cp-sim suite list --help\` shows how to list the templates and what they need.
`;

const SUITE_FLAGS: ReadonlySet<string> = new Set([
  "--select",
  "--exclude",
  "--tag",
  "--ocpp",
  "--junit",
  "--summary",
  "--html",
  "--profile",
  "--lenient",
  "--fail-on-skip",
  "--deviations",
  "--fail-on-stale-deviation",
  "--template-timeout",
]);

/** Flag to the environment variable `suite run` falls back to for it. */
export const ENV_SECRET_FLAGS: ReadonlyArray<readonly [string, string]> = [
  ["--basic-auth-pass", "OCPP_CP_BASIC_AUTH_PASSWORD"],
  ["--authorization-key", "OCPP_CP_AUTHORIZATION_KEY"],
];

export const OCPP_ALIASES: Readonly<Record<string, SuiteOcppVersion>> = {
  "1.6": "OCPP-1.6J",
  "2.0.1": "OCPP-2.0.1",
  "2.1": "OCPP-2.1",
};

/**
 * The flags a suite run uses: what makes a station connect and identify
 * itself, how it reconnects, and how the output looks. Every other flag of the
 * CLI does nothing here (a trace file, a scenario to start, a time scale, a
 * server mode...) and is refused rather than silently ignored.
 */
const ALLOWED_FLAGS: ReadonlySet<string> = new Set([
  "--cp-id",
  "--ws-url",
  "--ocpp-version",
  "--vendor",
  "--model",
  "--connectors",
  "--cpo-name",
  "--basic-auth-user",
  "--basic-auth-pass",
  "--security-profile",
  "--authorization-key",
  "--tls-ca",
  "--tls-cert",
  "--tls-key",
  "--insecure-tls-key-perms",
  "--header",
  "--ws-subprotocol",
  "--ws-cp-id-raw",
  "--ws-handshake-timeout-ms",
  "--ws-local-address",
  "--ws-max-payload",
  "--ws-no-compression",
  "--ws-no-subprotocol",
  "--ws-offer-subprotocol",
  "--ws-path-suffix",
  "--ws-ping-interval",
  "--ws-proxy",
  "--no-reconnect",
  "--reconnect-mode",
  "--reconnect-base-delay-ms",
  "--reconnect-jitter-ms",
  "--reconnect-max-attempts",
  "--reconnect-max-delay-ms",
  "--boot-retry-limit",
  "--inbound-validation",
  "--json",
  "--log-level",
  "--log-format",
]);

/** Flags that stand alone; every other flag takes the next token as value. */
const VALUELESS_FLAGS: ReadonlySet<string> = new Set([
  "--ws-cp-id-raw",
  "--ws-no-compression",
  "--ws-no-subprotocol",
  "--insecure-tls-key-perms",
  "--no-reconnect",
  "--json",
]);

/** setTimeout fires at once above this many milliseconds. */
const MAX_TIMER_MS = 2 ** 31 - 1;

class ParserExit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

/**
 * `suite run` arguments (everything after `suite run`). The suite-only flags
 * are taken out here; the rest goes to the same parser a charge point uses, so
 * Basic Auth, TLS, security profile and headers come for free.
 */
export function parseSuiteArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParsedSuiteArgs {
  const select: string[] = [];
  const tags: string[] = [];
  const exclude: string[] = [];
  let ocpp: string | undefined;
  let timeoutSeconds: number | undefined;
  let junitFile: string | undefined;
  let summaryFile: string | undefined;
  let htmlFile: string | undefined;
  let profileFile: string | undefined;
  let lenient = false;
  let failOnSkip = false;
  let failOnStaleDeviation = false;
  let deviationsFile: string | undefined;
  const explicit = new Set<string>();
  const rest: string[] = [];
  // The flag whose value is the next token, if that token is not a flag.
  let awaitingValue: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return { ok: false, message: SUITE_USAGE, help: true };
    }
    if (!arg.startsWith("--")) {
      // A token that is not a flag must be the value of the one before it; a
      // stray word (`suite run foo`, `-s tc001`) is refused, never ignored
      // (the default set would run instead of what the caller meant).
      if (awaitingValue === undefined) {
        return {
          ok: false,
          message:
            "Error: unexpected argument (flags start with --, and a value follows its flag)",
        };
      }
      awaitingValue = undefined;
      rest.push(arg);
      continue;
    }
    const [flag, inline] = splitFlag(arg);
    awaitingValue = undefined;
    if (
      arg.startsWith("--") &&
      !SUITE_FLAGS.has(flag) &&
      !ALLOWED_FLAGS.has(flag)
    ) {
      return {
        ok: false,
        message: `Error: ${flag} does nothing in suite run and is not accepted`,
      };
    }
    if (arg.startsWith("--")) explicit.add(flag);
    if (flag === "--lenient") {
      if (inline !== undefined) {
        return { ok: false, message: "Error: --lenient takes no value" };
      }
      lenient = true;
      continue;
    }
    if (flag === "--fail-on-skip") {
      if (inline !== undefined) {
        return { ok: false, message: "Error: --fail-on-skip takes no value" };
      }
      failOnSkip = true;
      continue;
    }
    if (flag === "--fail-on-stale-deviation") {
      if (inline !== undefined) {
        return {
          ok: false,
          message: "Error: --fail-on-stale-deviation takes no value",
        };
      }
      failOnStaleDeviation = true;
      continue;
    }
    const takesValue =
      flag === "--select" ||
      flag === "--exclude" ||
      flag === "--tag" ||
      flag === "--ocpp" ||
      flag === "--junit" ||
      flag === "--summary" ||
      flag === "--html" ||
      flag === "--profile" ||
      flag === "--deviations" ||
      flag === "--template-timeout";
    if (!takesValue) {
      // The charge point parser only knows `--flag value`: split `--flag=value`.
      if (inline !== undefined && !VALUELESS_FLAGS.has(flag)) {
        rest.push(flag, inline);
      } else {
        rest.push(arg);
      }
      if (inline === undefined && !VALUELESS_FLAGS.has(flag)) {
        awaitingValue = flag;
      }
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined || value.startsWith("--") || value === "") {
      return { ok: false, message: `Error: ${flag} needs a non-empty value` };
    }
    if (flag === "--select") select.push(value);
    else if (flag === "--exclude") exclude.push(value);
    else if (flag === "--tag") tags.push(value);
    else if (flag === "--ocpp") ocpp = value;
    else if (flag === "--junit") junitFile = value;
    else if (flag === "--summary") summaryFile = value;
    else if (flag === "--html") htmlFile = value;
    else if (flag === "--profile") profileFile = value;
    else if (flag === "--deviations") deviationsFile = value;
    else {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) {
        return {
          ok: false,
          message:
            "Error: --template-timeout must be a positive number of seconds",
        };
      }
      if (n * 1000 > MAX_TIMER_MS) {
        return {
          ok: false,
          message: `Error: --template-timeout is at most ${MAX_TIMER_MS / 1000} seconds`,
        };
      }
      timeoutSeconds = n;
    }
  }

  let aliasVersion: SuiteOcppVersion | undefined;
  if (ocpp !== undefined) {
    aliasVersion = OCPP_ALIASES[ocpp];
    if (!aliasVersion) {
      return {
        ok: false,
        message: `Error: --ocpp must be one of ${Object.keys(OCPP_ALIASES).join(", ")}`,
      };
    }
    if (
      rest.some(
        (a) => a === "--ocpp-version" || a.startsWith("--ocpp-version="),
      )
    ) {
      const given = valueOf(rest, "--ocpp-version");
      if (given !== aliasVersion) {
        return {
          ok: false,
          message: "Error: --ocpp and --ocpp-version name different versions",
        };
      }
    } else {
      rest.push("--ocpp-version", aliasVersion);
    }
  }

  // Secrets for a CI run come from the environment, never from a flag on a
  // command line (#1171). Only `suite run` reads these; a flag wins. The
  // values reach `options`, so the redactor of the run covers them.
  // Which flags were given is decided before any value is pushed: a value that
  // looks like a flag (a password `--authorization-key`) must not count as one.
  const givenFlags = new Set(
    ENV_SECRET_FLAGS.filter(([flag]) =>
      rest.some((a) => a === flag || a.startsWith(`${flag}=`)),
    ).map(([flag]) => flag),
  );
  for (const [flag, name] of ENV_SECRET_FLAGS) {
    const value = env[name];
    if (!givenFlags.has(flag) && value !== undefined && value !== "") {
      rest.push(flag, value);
    }
  }

  let options: CLIOptions;
  const realExit = process.exit;
  const realConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
  };
  // The connection-flag parser exits the process on a bad flag, with code 1,
  // after printing a message that often repeats the value it was given (a
  // password, a header). Here a bad flag is a run that could not be made: exit
  // 2, and the message names the flag only.
  const printed: string[] = [];
  const capture = (...args: unknown[]): void => {
    printed.push(args.map(String).join(" "));
  };
  console.log = console.warn = console.error = capture;
  // The parser prints the usage of a charge point on a bad flag; that is not
  // this command's usage, so it is held back as well.
  const realWrite = process.stderr.write;
  process.stderr.write = ((chunk: unknown): boolean => {
    printed.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  process.exit = ((code?: number) => {
    throw new ParserExit(code ?? 0);
  }) as typeof process.exit;
  try {
    options = parseArgs(["bun", "ocpp-cp-sim", ...rest]);
  } catch (err) {
    if (err instanceof ParserExit) {
      return { ok: false, message: flagOnlyMessage(printed.join("\n")) };
    }
    throw err;
  } finally {
    process.exit = realExit;
    process.stderr.write = realWrite;
    Object.assign(console, realConsole);
  }
  // Warnings of a parse that went through (a TLS key's permissions) still show.
  for (const line of printed) realConsole.error(line);

  if (
    options.daemon ||
    options.httpPort != null ||
    options.webConsolePort != null ||
    options.send !== null ||
    options.events ||
    options.stop
  ) {
    return {
      ok: false,
      message:
        "Error: suite run takes the connection flags of a charge point, not a server or client mode",
    };
  }
  const version = (options.ocppVersion ?? "OCPP-1.6J") as string;
  if (
    version !== "OCPP-1.6J" &&
    version !== "OCPP-2.0.1" &&
    version !== "OCPP-2.1"
  ) {
    return {
      ok: false,
      message: "Error: suite run needs an OCPP-J version (1.6, 2.0.1 or 2.1)",
    };
  }
  return {
    ok: true,
    args: {
      options,
      version,
      select,
      tags,
      exclude,
      templateTimeoutMs:
        (timeoutSeconds ?? DEFAULT_TEMPLATE_TIMEOUT_MS / 1000) * 1000,
      json: options.jsonMode,
      ...(junitFile === undefined ? {} : { junitFile }),
      ...(summaryFile === undefined ? {} : { summaryFile }),
      ...(htmlFile === undefined ? {} : { htmlFile }),
      ...(profileFile === undefined ? {} : { profileFile }),
      ...(deviationsFile === undefined ? {} : { deviationsFile }),
      lenient,
      failOnSkip,
      failOnStaleDeviation,
      explicit,
    },
  };
}

function splitFlag(arg: string): [string, string | undefined] {
  const eq = arg.indexOf("=");
  return arg.startsWith("--") && eq > 0
    ? [arg.slice(0, eq), arg.slice(eq + 1)]
    : [arg, undefined];
}

function valueOf(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const [f, inline] = splitFlag(argv[i]);
    if (f === flag) return inline ?? argv[i + 1];
  }
  return undefined;
}

/**
 * What is said about a rejected argument: the flag names the parser mentioned,
 * never the text around them (that is where a value would be).
 */
function flagOnlyMessage(printed: string): string {
  // The parser's first "Error:" line is about the flag at fault; what follows
  // it is the charge point usage, which names every flag.
  const errorLine = printed
    .split("\n")
    .find((line) => line.startsWith("Error:"));
  const flags = new Set<string>();
  for (const match of (errorLine ?? printed).matchAll(/--[a-z][a-z0-9-]*/g)) {
    if (ALLOWED_FLAGS.has(match[0])) flags.add(match[0]);
  }
  if (flags.size === 0) return "Error: invalid arguments";
  const names = [...flags].join(", ");
  if (errorLine && / is required\b/.test(errorLine)) {
    return `Error: ${names} is required`;
  }
  if (errorLine && / requires a value\b/.test(errorLine)) {
    return `Error: ${names} requires a value`;
  }
  return `Error: invalid value for ${names}`;
}
