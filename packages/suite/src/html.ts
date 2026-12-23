import { escapeHtml } from "./escape";
import { frameLine, framesAroundFailure } from "./frames";
import { staleDeviationReason } from "./deviations";
import { isNotPassed } from "./outcome";
import { defaultRedactor, redactResult, type Redactor } from "./redact";
import { versionLabel } from "./select";
import {
  failOnSkipReason,
  skipReport,
  type ResultOutcome,
  type SuiteResult,
  type TemplateResult,
} from "./runSuite";

const CSS = `
body{font:14px/1.45 system-ui,sans-serif;margin:2rem;color:#1b1f24;background:#fff}
h1{font-size:1.4rem;margin:0 0 .25rem}
.meta{color:#57606a;margin-bottom:1rem}
table{border-collapse:collapse;width:100%;margin:1rem 0}
th,td{border:1px solid #d0d7de;padding:.35rem .6rem;text-align:left;vertical-align:top}
th{background:#f6f8fa}
.PASS{color:#1a7f37;font-weight:600}.FAIL{color:#cf222e;font-weight:600}
.WARN{color:#9a6700;font-weight:600}.SKIP{color:#57606a;font-weight:600}
.setup{border:1px solid #cf222e;background:#ffebe9;padding:.6rem 1rem;margin:1rem 0}
details{margin:.5rem 0;border:1px solid #d0d7de;padding:.4rem .8rem}
summary{cursor:pointer}
pre{background:#f6f8fa;padding:.5rem;overflow:auto;white-space:pre-wrap;word-break:break-word}
pre .ref{background:#fff8c5;font-weight:600}
`;

const e = escapeHtml;

function details(result: TemplateResult): string {
  const problems = (result.run?.assertions ?? []).filter(isNotPassed);
  const frames = framesAroundFailure(result);
  const parts: string[] = [];
  if (problems.length > 0) {
    parts.push(
      "<ul>",
      ...problems.map(
        (a) =>
          `<li><code>${e(a.id)}</code> [${e(a.severity)}] ${e(a.description)}${a.detail ? `: ${e(a.detail)}` : ""}</li>`,
      ),
      "</ul>",
    );
  }
  for (const err of result.run?.errors ?? []) {
    parts.push(`<p>error: ${e(err)}</p>`);
  }
  if (result.specRefs !== undefined) {
    parts.push(
      `<p>Requirements: ${result.specRefs.map((r) => `<code>${e(r)}</code>`).join(", ")}</p>`,
    );
  }
  if (frames.length > 0) {
    parts.push(
      `<p>Frames around the failure (the ones the assertions point at are highlighted):</p>`,
      `<pre>${frames
        .map(({ frame, referenced }) =>
          referenced
            ? `<span class="ref">${e(frameLine(frame))}</span>`
            : e(frameLine(frame)),
        )
        .join("\n")}</pre>`,
    );
  }
  if (parts.length === 0) return "";
  return `<details><summary>${e(result.templateId)}: ${e(result.reason ?? result.outcome)}</summary>${parts.join("")}</details>`;
}

const OUTCOMES: readonly ResultOutcome[] = ["FAIL", "WARN", "SKIP", "PASS"];
/** Only in a run given a ledger, so a run without one renders as before. */
const KNOWN_CSS = ".KNOWN{color:#8250df;font-weight:600}\n";

/**
 * One self-contained HTML page: summary, one row per template with its
 * outcome and reason, and for every FAIL / WARN the failed assertions and the
 * frames around the failure. No script, no external asset; a content-security
 * policy forbids both. Pure; the redactor is applied to the free-text values first and the
 * page is escaped after.
 */
export function toHtml(
  suite: SuiteResult,
  redact: Redactor = defaultRedactor,
): string {
  const result = redactResult(suite, redact);
  const s = result.summary;
  const rows = result.results
    .map(
      (r) =>
        `<tr><td class="${r.outcome}">${r.outcome}</td><td><code>${e(r.templateId)}</code></td><td>${e(
          r.deviation === undefined
            ? (r.reason ?? "")
            : `known deviation (${r.deviation.expected}): ${r.deviation.reason.trim()}${r.deviation.link ? ` ${r.deviation.link}` : ""}`,
        )}</td><td>${(r.durationMs / 1000).toFixed(1)} s</td></tr>`,
    )
    .join("\n");
  const failing = result.results
    .filter((r) => r.outcome === "FAIL" || r.outcome === "WARN")
    .map(details)
    .filter((d) => d !== "")
    .join("\n");
  const title = `OCPP ${versionLabel(result.version)} suite`;
  const html = [
    `<!doctype html>`,
    `<html lang="en"><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<title>${e(title)}</title><style>${CSS}${s.known === undefined ? "" : KNOWN_CSS}</style></head><body>`,
    `<h1>${e(title)}</h1>`,
    `<div class="meta">CSMS <code>${e(result.csms)}</code>: ${(s.known === undefined ? OUTCOMES : [...OUTCOMES, "KNOWN" as const]).map((o) => `<span class="${o}">${s[o.toLowerCase() as "pass" | "fail" | "warn" | "skip" | "known"]} ${o}</span>`).join(", ")}</div>`,
    ...(result.staleDeviations ?? []).map(
      (d) =>
        `<div class="setup"><strong>${e(d.template)}</strong> now passes: remove its entry from the deviations ledger.</div>`,
    ),
    staleDeviationReason(
      result.staleDeviations,
      result.failOnStaleDeviation,
    ) === undefined
      ? ""
      : `<div class="setup"><strong>FAILED by ${e(staleDeviationReason(result.staleDeviations, result.failOnStaleDeviation) ?? "")}</strong></div>`,
    skipReport(result).skipped === 0
      ? ""
      : `<div class="setup"><strong>${skipReport(result).skipped} of ${skipReport(result).total} templates were skipped</strong>, so this run does not cover them: ${skipReport(
          result,
        )
          .reasons.slice(0, 5)
          .map((g) => `${g.count} &times; ${e(g.reason)}`)
          .join("; ")}</div>`,
    failOnSkipReason(result) === undefined
      ? ""
      : `<div class="setup"><strong>FAILED by ${e(failOnSkipReason(result) ?? "")}</strong></div>`,
    result.setupError === undefined
      ? ""
      : `<div class="setup"><strong>The run was not completed.</strong> Setup error: ${e(result.setupError)}</div>`,
    `<table><thead><tr><th>Outcome</th><th>Template</th><th>Reason</th><th>Time</th></tr></thead><tbody>`,
    rows,
    `</tbody></table>`,
    failing === "" ? "" : `<h2>Failures and warnings</h2>\n${failing}`,
    `<p class="meta">A self-test of the simulator's bundled templates, not an OCA conformance result.</p>`,
    `</body></html>`,
    ``,
  ].join("\n");
  return html;
}
