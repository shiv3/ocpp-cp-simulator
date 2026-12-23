import type { SuiteOcppVersion } from "@ocpp-cp-simulator/suite/driver";
import {
  listTemplateInfos,
  type ListedTemplate,
} from "@ocpp-cp-simulator/suite/list";
import { escapeControl } from "@ocpp-cp-simulator/suite/terminal";
import { bundledTemplateInfos } from "./inProcessDriver";
import { OCPP_ALIASES } from "./parseSuiteArgs";

export const SUITE_LIST_USAGE = `Usage: ocpp-cp-sim suite list [--ocpp 1.6|2.0.1|2.1]
                            [--select <text>]... [--tag <tag>]... [--json]

Lists the bundled templates without connecting to a CSMS: id, OCPP versions,
whether the default run of a version includes it, tags, the hooks and profile
keys it needs, and the specification requirement ids it checks.

  --ocpp <1.6|2.0.1|2.1>  only the templates written for this version (default: all)
  --select <text>         keep templates whose id matches the text, as in
                          \`suite run\` (repeatable)
  --tag <tag>             keep templates carrying every given tag (repeatable)
  --json                  print one JSON object instead of the table

Selection is the one of \`suite run\`: without --select and --tag every template
of the version is listed (the "default" column says which ones a run without
filters starts); with them, exactly the templates a run would select. A value
that matches nothing exits 2. Exit status: 0 listed, 2 bad arguments.
`;

interface ListArgs {
  readonly version?: SuiteOcppVersion;
  readonly select: string[];
  readonly tags: string[];
  readonly json: boolean;
}

type ParsedListArgs =
  | { readonly ok: true; readonly args: ListArgs }
  | { readonly ok: false; readonly message: string; readonly help?: boolean };

export function parseListArgs(argv: readonly string[]): ParsedListArgs {
  const select: string[] = [];
  const tags: string[] = [];
  let version: SuiteOcppVersion | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return { ok: false, message: SUITE_LIST_USAGE, help: true };
    }
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    if (flag === "--json") {
      if (inline !== undefined) {
        return { ok: false, message: "Error: --json takes no value" };
      }
      json = true;
      continue;
    }
    if (flag !== "--select" && flag !== "--tag" && flag !== "--ocpp") {
      return {
        ok: false,
        message: arg.startsWith("--")
          ? `Error: ${flag} is not a flag of suite list`
          : "Error: unexpected argument (flags start with --, and a value follows its flag)",
      };
    }
    const value = inline ?? argv[++i];
    if (value === undefined || value.startsWith("--") || value === "") {
      return { ok: false, message: `Error: ${flag} needs a non-empty value` };
    }
    if (flag === "--select") select.push(value);
    else if (flag === "--tag") tags.push(value);
    else {
      const mapped = OCPP_ALIASES[value];
      if (!mapped) {
        return {
          ok: false,
          message: `Error: --ocpp must be one of ${Object.keys(OCPP_ALIASES).join(", ")}`,
        };
      }
      version = mapped;
    }
  }
  return {
    ok: true,
    args: { ...(version ? { version } : {}), select, tags, json },
  };
}

const cell = (items: readonly string[] | null, empty = "-"): string =>
  items === null ? "?" : items.length === 0 ? empty : items.join(",");

/** The table: one line per template, columns padded to the longest value. */
export function formatList(templates: readonly ListedTemplate[]): string {
  const rows: string[][] = [
    ["ID", "OCPP", "DEFAULT", "TAGS", "NEEDS", "SPEC REFS"],
    ...templates.map((t) => [
      t.id,
      t.ocppVersions.join(","),
      cell(t.defaultSetOf),
      cell(t.tags),
      needsCell(t),
      cell(t.specRefs),
    ]),
  ].map((r) => r.map(escapeControl));
  const widths = rows[0].map((_, c) =>
    Math.max(...rows.map((r) => r[c].length)),
  );
  const lines = rows.map((r) =>
    r.map((v, c) => (c === r.length - 1 ? v : v.padEnd(widths[c]))).join("  "),
  );
  return `${lines.join("\n")}\n${templates.length} template${templates.length === 1 ? "" : "s"}\n`;
}

/** `hook:<name>` and `profile:<key>` items; "?" when the driver cannot tell. */
function needsCell(t: ListedTemplate): string {
  if (t.hooks === null || t.profileKeys === null) return "?";
  const items = [
    ...t.hooks.map((h) => `hook:${h}`),
    ...t.profileKeys.map((k) => `profile:${k}`),
  ];
  return items.length === 0 ? "-" : items.join(",");
}

export interface SuiteListDeps {
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
}

/**
 * `ocpp-cp-sim suite list`: what `suite run` would be able to select, without
 * a CSMS. Exit 0 listed, 2 bad arguments or a filter that matches nothing.
 */
export function runSuiteList(
  argv: readonly string[],
  deps: SuiteListDeps = {},
): number {
  const out = deps.stdout ?? ((t: string) => void process.stdout.write(t));
  const err = deps.stderr ?? ((t: string) => void process.stderr.write(t));
  const parsed = parseListArgs(argv);
  if (!parsed.ok) {
    if (parsed.help) {
      out(parsed.message);
      return 0;
    }
    err(`${escapeControl(parsed.message)}\n`);
    return 2;
  }
  const { args } = parsed;
  const listed = listTemplateInfos(bundledTemplateInfos(), {
    ...(args.version ? { version: args.version } : {}),
    select: args.select,
    tags: args.tags,
  });
  if (!listed.ok) {
    err(`Error: ${escapeControl(listed.message)}\n`);
    return 2;
  }
  out(
    args.json
      ? `${JSON.stringify({ version: args.version ?? null, templates: listed.templates }, null, 2)}\n`
      : formatList(listed.templates),
  );
  return 0;
}
