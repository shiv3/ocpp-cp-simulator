import type { SuiteOcppVersion } from "@ocpp-cp-simulator/suite/driver";
import { DEFAULT_TEMPLATE_TIMEOUT_MS } from "@ocpp-cp-simulator/suite/runSuite";
import { parseArgs } from "../cli/parseArgs";
import type { CLIOptions } from "../types";

export interface SuiteArgs {
  readonly options: CLIOptions;
  readonly version: SuiteOcppVersion;
  readonly select: readonly string[];
  readonly tags: readonly string[];
  readonly templateTimeoutMs: number;
  readonly json: boolean;
}

export type ParsedSuiteArgs =
  | { readonly ok: true; readonly args: SuiteArgs }
  | { readonly ok: false; readonly message: string; readonly help?: boolean };

export const SUITE_USAGE = `Usage: ocpp-cp-sim suite run --ws-url <url> --cp-id <id> [--ocpp 1.6|2.0.1|2.1]
                            [--select <text>]... [--tag <tag>]...
                            [--template-timeout <seconds>] [--json]
                            [connection flags of a charge point]

Runs the bundled cert16-* / cert201-* templates (or the ones selected) against
one CSMS, each on a fresh station, and prints one outcome per template.

  --select <text>           keep templates whose id contains the text (repeatable)
  --tag <tag>               keep templates carrying every given tag (repeatable)
  --ocpp <1.6|2.0.1|2.1>    OCPP version; same as --ocpp-version OCPP-1.6J|...
  --template-timeout <s>    cap per template, default ${DEFAULT_TEMPLATE_TIMEOUT_MS / 1000}
  --json                    print one JSON object instead of the table
  --log-level <level>       station log lines on stderr, default warn

Exit status: 0 no template failed, 1 at least one failed, 2 the run could not
be completed (setup error, bad arguments, nothing selected).
`;

const SUITE_FLAGS: ReadonlySet<string> = new Set([
  "--select",
  "--tag",
  "--ocpp",
  "--template-timeout",
]);

const OCPP_ALIASES: Readonly<Record<string, SuiteOcppVersion>> = {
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
export function parseSuiteArgs(argv: readonly string[]): ParsedSuiteArgs {
  const select: string[] = [];
  const tags: string[] = [];
  let ocpp: string | undefined;
  let timeoutSeconds: number | undefined;
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return { ok: false, message: SUITE_USAGE, help: true };
    }
    const [flag, inline] = splitFlag(arg);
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
    const takesValue =
      flag === "--select" ||
      flag === "--tag" ||
      flag === "--ocpp" ||
      flag === "--template-timeout";
    if (!takesValue) {
      rest.push(arg);
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined || value.startsWith("--") || value === "") {
      return { ok: false, message: `Error: ${flag} needs a non-empty value` };
    }
    if (flag === "--select") select.push(value);
    else if (flag === "--tag") tags.push(value);
    else if (flag === "--ocpp") ocpp = value;
    else {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) {
        return {
          ok: false,
          message:
            "Error: --template-timeout must be a positive number of seconds",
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

  let options: CLIOptions;
  const realExit = process.exit;
  // The connection-flag parser exits the process on a bad flag, with code 1.
  // Here a bad flag is a run that could not be made: exit 2, like the rest.
  process.exit = ((code?: number) => {
    throw new ParserExit(code ?? 0);
  }) as typeof process.exit;
  try {
    options = parseArgs(["bun", "ocpp-cp-sim", ...rest]);
  } catch (err) {
    if (err instanceof ParserExit) {
      return { ok: false, message: "Error: invalid arguments (see above)" };
    }
    throw err;
  } finally {
    process.exit = realExit;
  }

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
      templateTimeoutMs:
        (timeoutSeconds ?? DEFAULT_TEMPLATE_TIMEOUT_MS / 1000) * 1000,
      json: options.jsonMode,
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
