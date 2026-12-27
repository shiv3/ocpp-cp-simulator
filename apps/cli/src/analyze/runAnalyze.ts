/**
 * `analyze` subcommand orchestration (issue #188 Track 3): assembles the
 * OCPP DebugKit toolkit's own building blocks into the one pipeline it
 * doesn't ship as a single call, per charge point.
 *
 * The toolkit is imported dynamically, and ONLY its `/core` and `/reporter`
 * subpaths -- never the package root, and never `/cli` (which runs
 * `program.parse()` at module load, a real side effect on our own argv).
 * A dynamic import also means a missing/broken install fails inside
 * `runAnalyze()` with our own message instead of crashing every other CLI
 * mode at startup.
 *
 * Only `import type` (fully erased at compile time, no runtime import) is
 * used for the toolkit's types so the type-checker can see its shapes
 * without that also constituting an eager load.
 */

import * as fs from "fs";
import * as path from "path";
import {
  recordsToJsonl,
  splitTraceRecords,
  type TraceSplit,
} from "./splitTrace";
import {
  fetchCpTraceOcppVersion,
  fetchStoredLogs,
  fetchStoredLogsInfo,
} from "../client";
import {
  linesAreMissing,
  markUncertainFindings,
  type MissingLogLines,
} from "@ocpp-cp-simulator/trace/missingLogLines";
import { missingLinesNotice, prependNotice } from "./missingLinesNotice";
import { logLinesToTrace } from "@ocpp-cp-simulator/trace/logEntryToTrace";
import { DEFAULT_HTTP_PORT } from "../server/constants";
import type { AnalysisResult } from "@ocpp-debugkit/toolkit/reporter";
import type { TraceRecord } from "@open-ocpp-trace/core";

/** Same default the other client modes (--send/--stop/--events) resolve to. */
const DEFAULT_DAEMON_URL = `http://127.0.0.1:${DEFAULT_HTTP_PORT}`;

/**
 * Pull a charge point's stored logs off a running daemon and adapt them into
 * trace JSONL, so `analyze` works against a daemon that was started WITHOUT
 * `--trace-output`.
 *
 * The daemon persists its log entries, and `logEntryToTrace` already maps
 * exactly that `{timestamp, level, type, message, cpId}` shape, so no new
 * wire format is involved: this is the file-less path through the same
 * adapter, not a second one. Non-wire log lines (scenario/diagnostic chatter)
 * map to null and drop out here, which is why an all-chatter log yields empty
 * text and the caller reports "nothing to analyze".
 */
async function fetchDaemonTrace(
  opts: AnalyzeOptions,
): Promise<{ text: string; missing: MissingLogLines | null }> {
  const loc = {
    httpUrl: opts.httpUrl ?? DEFAULT_DAEMON_URL,
    basicAuth: opts.httpBasicAuth ?? null,
  };
  const lines = await fetchStoredLogs(loc, opts.cpId as string);
  const missing = await fetchStoredLogsInfo(loc, opts.cpId as string);
  // The stored lines carry no version; stamp the station's so a 2.x station's
  // frames are excluded (counted) instead of read as 1.6. An unanswered
  // lookup keeps the version-less (1.6J) reading.
  const ocppVersion = await fetchCpTraceOcppVersion(loc, opts.cpId as string);
  const records = logLinesToTrace(lines, {
    chargePointId: opts.cpId,
    ...(ocppVersion ? { ocppVersion } : {}),
  });
  return { text: recordsToJsonl(records), missing };
}

// Shared with the web console's Session Analysis tab (issue #188 PoC item
// 8) -- moved to a browser-safe module (no node imports) so both surfaces
// use the same verbatim text; re-exported here so existing imports of
// `ANALYZE_DISCLAIMER` from this module keep working unchanged.
import { ANALYZE_DISCLAIMER } from "@ocpp-cp-simulator/trace/analysisDisclaimer";
export { ANALYZE_DISCLAIMER };

export interface AnalyzeOptions {
  /** Trace file to read. Undefined when `fromDaemon` is set. */
  file?: string;
  output?: string;
  format?: "html" | "markdown";
  /** Build the trace from a running daemon's stored logs instead of a file. */
  fromDaemon?: true;
  cpId?: string;
  httpUrl?: string;
  httpBasicAuth?: { username: string; password: string };
  /** How to group trace records before analysis. Undefined means
   *  "charge-point" (see splitTrace.ts's module docstring for what
   *  "connector" does and why it's opt-in). */
  splitBy?: "charge-point" | "connector";
}

/** Label for the bucket of records with no `chargePointId` at all. */
const UNATTRIBUTED_GROUP_LABEL = "(no chargePointId)";

export function resolveReportFormat(
  output: string | undefined,
  format: "html" | "markdown" | undefined,
): "html" | "markdown" {
  if (format) return format;
  if (output && output.toLowerCase().endsWith(".html")) return "html";
  return "markdown";
}

/** Charge point ids are operator-controlled strings and land directly in a
 *  filename (multi-CP `--output` splitting); neutralize path separators and
 *  anything else a filesystem might treat specially. */
export function sanitizeCpIdForFilename(cpId: string): string {
  return cpId.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** `out.html` + `CP001` -> `out.CP001.html` (multi-CP `--output` splitting). */
export function perGroupOutputPath(
  outputPath: string,
  chargePointId: string,
): string {
  const dir = path.dirname(outputPath);
  const ext = path.extname(outputPath);
  const base = path.basename(outputPath, ext);
  const fileName = `${base}.${sanitizeCpIdForFilename(chargePointId)}${ext}`;
  return dir === "." ? fileName : path.join(dir, fileName);
}

/** Inserts a numeric suffix before `path`'s extension: `out.CP_A.html` ->
 *  `out.CP_A.2.html`. Used to disambiguate a sanitized-filename collision
 *  between two distinct chargePointIds (e.g. "CP/A" and "CP_A" both
 *  sanitize to "CP_A"). */
function withNumericSuffix(outPath: string, n: number): string {
  const dir = path.dirname(outPath);
  const ext = path.extname(outPath);
  const base = path.basename(outPath, ext);
  const fileName = `${base}.${n}${ext}`;
  return dir === "." ? fileName : path.join(dir, fileName);
}

/** Computes each group's per-CP output path, in group iteration order,
 *  disambiguating any sanitized-filename collision deterministically: the
 *  first occupant of a filename keeps the plain path, later occupants get
 *  `.2`, `.3`, ... suffixes inserted before the extension. Returns the
 *  resolved path for each group plus a stderr note for any group that had
 *  to be disambiguated (see Fix 1, issue #188 review). */
function resolveGroupOutputPaths(
  outputPath: string,
  groups: Group[],
): { path: string; note?: string }[] {
  const used = new Set<string>();
  const resolved: { path: string; note?: string }[] = [];
  for (const group of groups) {
    const candidate = perGroupOutputPath(outputPath, group.id);
    if (!used.has(candidate)) {
      used.add(candidate);
      resolved.push({ path: candidate });
      continue;
    }
    let n = 2;
    let disambiguated = withNumericSuffix(candidate, n);
    while (used.has(disambiguated)) {
      n++;
      disambiguated = withNumericSuffix(candidate, n);
    }
    used.add(disambiguated);
    resolved.push({
      path: disambiguated,
      note:
        `Note: charge point "${group.id}" sanitizes to the same report ` +
        `filename as another charge point; writing its report to ` +
        `${disambiguated} instead of ${candidate}`,
    });
  }
  return resolved;
}

export function appendMarkdownDisclaimer(markdown: string): string {
  const separator = markdown.endsWith("\n") ? "\n" : "\n\n";
  return `${markdown}${separator}${ANALYZE_DISCLAIMER}\n`;
}

export function injectHtmlDisclaimer(html: string): string {
  const marker = "</body>";
  const fragment = `<p>${ANALYZE_DISCLAIMER}</p>`;
  const idx = html.lastIndexOf(marker);
  if (idx === -1) return `${html}${fragment}`;
  return `${html.slice(0, idx)}${fragment}${html.slice(idx)}`;
}

/** `ocppVersion` for the group's metadata, only when every record that
 *  states one agrees (records with no `ocppVersion` field don't count
 *  against uniformity) -- otherwise the field is left undefined rather than
 *  guessing. */
function detectUniformOcppVersion(
  records: readonly TraceRecord[],
): string | undefined {
  let version: string | undefined;
  for (const { ocppVersion } of records) {
    if (ocppVersion === undefined) continue;
    if (version === undefined) {
      version = ocppVersion;
    } else if (version !== ocppVersion) {
      return undefined;
    }
  }
  return version;
}

interface Group {
  id: string;
  records: TraceRecord[];
}

/** Prints the non-zero exclusion counts on stderr; prints nothing when no
 *  line was excluded. */
function writeExclusionSummary(excluded: TraceSplit["excluded"]): void {
  const { soap, unsupportedOcppVersion, unparseableLine, invalidRecord } =
    excluded;
  if (
    soap > 0 ||
    unsupportedOcppVersion > 0 ||
    unparseableLine > 0 ||
    invalidRecord > 0
  ) {
    process.stderr.write(
      `excluded: ${soap} soap record(s), ${unsupportedOcppVersion} non-1.6 record(s), ${unparseableLine} unparseable line(s), ${invalidRecord} invalid record(s)\n`,
    );
  }
}

/** What the report's `metadata.source` should say about where the trace
 *  came from. A daemon-sourced run has no file to name, and "which daemon,
 *  which charge point" is what makes the report reproducible. */
export function describeTraceSource(opts: AnalyzeOptions): string {
  if (opts.fromDaemon) {
    const target = opts.httpUrl ?? DEFAULT_DAEMON_URL;
    return `daemon ${target} (cp ${opts.cpId})`;
  }
  return opts.file ?? "(unknown)";
}

export async function runAnalyze(opts: AnalyzeOptions): Promise<number> {
  // One chunk for the SDK reader (#886): the daemon's JSONL text, or the
  // file's raw bytes so the reader decodes UTF-8 and handles a BOM and CRLF.
  let source: [string] | [Buffer];
  let missing: MissingLogLines | null = null;
  if (opts.fromDaemon) {
    let text: string;
    try {
      ({ text, missing } = await fetchDaemonTrace(opts));
    } catch (err) {
      process.stderr.write(
        `Error: cannot read logs from daemon: ${
          err instanceof Error ? err.message : String(err)
        }\n`,
      );
      return 1;
    }
    if (text.trim() === "") {
      process.stderr.write(
        `Error: the daemon has no stored OCPP wire logs for charge point ` +
          `${opts.cpId} (nothing to analyze)\n`,
      );
      return 1;
    }
    source = [text];
  } else {
    try {
      source = [fs.readFileSync(opts.file as string)];
    } catch (err) {
      process.stderr.write(
        `Error: cannot read trace file: ${
          err instanceof Error ? err.message : String(err)
        }\n`,
      );
      return 1;
    }
  }

  const split = await splitTraceRecords(source, opts.splitBy ?? "charge-point");

  const groups: Group[] = [];
  for (const [cpId, records] of split.byChargePoint)
    groups.push({ id: cpId, records });
  if (split.unattributed.length > 0) {
    groups.push({ id: UNATTRIBUTED_GROUP_LABEL, records: split.unattributed });
  }

  if (groups.length === 0) {
    writeExclusionSummary(split.excluded);
    process.stderr.write(
      "Error: no analyzable records found in trace file " +
        "(all records were excluded or unparseable)\n",
    );
    return 1;
  }

  // Toolkit facts (probed against the real 0.4.2 install, not inferred):
  // no single analyze() call -- parseOpenOcppTrace -> buildSessionTimeline ->
  // detectFailures -> summarizeSessions is the pipeline, assembled here.
  let core: typeof import("@ocpp-debugkit/toolkit/core");
  let reporter: typeof import("@ocpp-debugkit/toolkit/reporter");
  try {
    core = await import("@ocpp-debugkit/toolkit/core");
    reporter = await import("@ocpp-debugkit/toolkit/reporter");
  } catch {
    process.stderr.write(
      "Error: @ocpp-debugkit/toolkit is not installed (analyze requires it)\n",
    );
    return 1;
  }
  const {
    parseOpenOcppTrace,
    buildSessionTimeline,
    detectFailures,
    summarizeSessions,
  } = core;
  const { generateMarkdownReport, generateHtmlReport } = reporter;

  const format = resolveReportFormat(opts.output, opts.format);

  // Per-group output paths are computed up front, in group iteration order,
  // so a sanitized-filename collision between two distinct chargePointIds
  // (Fix 1, issue #188 review) is resolved deterministically before any
  // file is written, rather than the second write silently clobbering the
  // first.
  const outputPaths: { path: string; note?: string }[] | undefined = opts.output
    ? groups.length === 1
      ? [{ path: opts.output }]
      : resolveGroupOutputPaths(opts.output, groups)
    : undefined;

  const stderrSummaryLines: string[] = [];
  const stdoutSections: string[] = [];
  const writtenPaths: string[] = [];
  let hadError = false;

  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];

    // The toolkit pipeline (parseOpenOcppTrace -> buildSessionTimeline ->
    // detectFailures -> summarizeSessions -> report generation) is not
    // guaranteed to succeed for every charge point's data -- one CP's
    // malformed session must not abort the whole run any more than a write
    // failure does: other groups still get analyzed and reported, and the
    // per-group summaries, exclusion counts, and disclaimer below are still
    // printed. The run is still flagged as an operational error via the
    // shared exit-code flag.
    let content: string;
    try {
      const { events, warnings } = parseOpenOcppTrace(
        recordsToJsonl(group.records),
      );
      const sessions = buildSessionTimeline(events);
      const found = detectFailures(events, sessions);
      const cut = linesAreMissing(missing)
        ? markUncertainFindings(events, sessions, found)
        : null;
      const failures = cut?.failures ?? found;
      const summaries = summarizeSessions(sessions, failures);
      const result: AnalysisResult = {
        events,
        sessions,
        failures,
        summaries,
        warnings,
        metadata: {
          stationId: group.id,
          source: describeTraceSource(opts),
          ocppVersion: detectUniformOcppVersion(group.records),
        },
      };

      content =
        format === "html"
          ? injectHtmlDisclaimer(generateHtmlReport(result))
          : appendMarkdownDisclaimer(generateMarkdownReport(result));
      if (cut && missing) {
        content = prependNotice(content, format, missing, cut.cutSessions);
      }

      stderrSummaryLines.push(
        `${group.id}: ${events.length} events, ${failures.length} failures` +
          (cut?.uncertain ? ` (${cut.uncertain} uncertain)` : ""),
      );
    } catch (err) {
      hadError = true;
      process.stderr.write(
        `Error: cannot analyze charge point ${group.id}: ${
          err instanceof Error ? err.message : String(err)
        }\n`,
      );
      continue;
    }

    if (outputPaths) {
      const { path: outPath, note } = outputPaths[i];
      if (note) process.stderr.write(`${note}\n`);
      // A write failure (Fix 2, issue #188 review) must not abort the run,
      // for the same reason as the analysis failure above.
      try {
        fs.writeFileSync(outPath, content);
        writtenPaths.push(outPath);
      } catch (err) {
        hadError = true;
        process.stderr.write(
          `Error: cannot write report file: ${outPath}: ${
            err instanceof Error ? err.message : String(err)
          }\n`,
        );
      }
    } else {
      // No --output: everything goes to stdout. The brief's default shape
      // is markdown with a per-group heading; a self-contained HTML report
      // has no sensible place for that heading, so an explicit `--format
      // html` with no `--output` instead separates groups with an HTML
      // comment marker (still one valid concatenated stream to redirect).
      stdoutSections.push(
        format === "html"
          ? `<!-- Charge point ${group.id} -->\n${content}`
          : `# Charge point ${group.id}\n\n${content}`,
      );
    }
  }

  for (const writtenPath of writtenPaths) {
    process.stdout.write(`Wrote report: ${writtenPath}\n`);
  }
  if (stdoutSections.length > 0) {
    process.stdout.write(stdoutSections.join("\n\n"));
  }

  for (const line of stderrSummaryLines) {
    process.stderr.write(`${line}\n`);
  }
  writeExclusionSummary(split.excluded);
  if (linesAreMissing(missing)) {
    process.stderr.write(`Note: ${missingLinesNotice(missing)}\n`);
  }
  process.stderr.write(`${ANALYZE_DISCLAIMER}\n`);

  return hadError ? 1 : 0;
}
