import { staleDeviationReason } from "./deviations";
import { failOnSkipReason, type SuiteResult } from "./runSuite";
import { defaultRedactor, redactResult, type Redactor } from "./redact";
import { versionLabel } from "./select";
import { escapeControl } from "./terminal";

/** Rows listed per section; the rest is counted. */
const MAX_ROWS = 50;
/** Longest text of one table cell, characters. */
const MAX_CELL = 300;

/**
 * Text from a CSMS (a reason, an assertion detail) inside a Markdown table:
 * control characters become visible escapes, as for the terminal, and every
 * character Markdown or HTML would act on is backslash-escaped, so the text
 * cannot start a link, an image, a heading, a table cell or a tag. A workflow
 * command (`::error::`) cannot start a line, since a line break is escaped.
 */
export function escapeMarkdown(text: string): string {
  const cut = text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}...` : text;
  return escapeControl(cut).replace(/[\\`*_{}[\]<>()#+!|~&:@$%^=-]/g, "\\$&");
}

/**
 * A GitHub step summary (`$GITHUB_STEP_SUMMARY`): the counts, then FAIL, WARN
 * and SKIP with their reasons. PASS is a count only. Pure; the redactor is
 * applied to the free text first, and the Markdown is escaped after.
 */
export function toMarkdown(
  suite: SuiteResult,
  redact: Redactor = defaultRedactor,
): string {
  const result = redactResult(suite, redact);
  const s = result.summary;
  const known = s.known !== undefined;
  const out: string[] = [
    `## OCPP ${escapeMarkdown(versionLabel(result.version))} suite`,
    ``,
    `CSMS: ${escapeMarkdown(result.csms)}`,
    ``,
    known
      ? `| PASS | FAIL | WARN | SKIP | KNOWN |`
      : `| PASS | FAIL | WARN | SKIP |`,
    known
      ? `| ---: | ---: | ---: | ---: | ---: |`
      : `| ---: | ---: | ---: | ---: |`,
    known
      ? `| ${s.pass} | ${s.fail} | ${s.warn} | ${s.skip} | ${s.known} |`
      : `| ${s.pass} | ${s.fail} | ${s.warn} | ${s.skip} |`,
    ``,
  ];
  const staleGate = staleDeviationReason(
    result.staleDeviations,
    result.failOnStaleDeviation,
  );
  if (staleGate !== undefined) {
    out.push(`**FAILED by ${escapeMarkdown(staleGate)}**`, ``);
  }
  const gated = failOnSkipReason(result);
  if (gated !== undefined)
    out.push(`**FAILED by ${escapeMarkdown(gated)}**`, ``);
  if (result.setupError !== undefined) {
    out.push(
      `**The run was not completed.** ${escapeMarkdown(result.setupError)}`,
      ``,
    );
  }
  for (const outcome of ["FAIL", "WARN", "SKIP", "KNOWN"] as const) {
    const rows = result.results.filter((r) => r.outcome === outcome);
    if (rows.length === 0) continue;
    out.push(
      `### ${outcome} (${rows.length})`,
      ``,
      `| Template | Reason | Requirements |`,
      `| --- | --- | --- |`,
    );
    for (const r of rows.slice(0, MAX_ROWS)) {
      out.push(
        `| ${escapeMarkdown(r.templateId)} | ${escapeMarkdown(
          r.deviation === undefined
            ? (r.reason ?? "")
            : `${r.deviation.expected}: ${r.deviation.reason.trim()}${r.deviation.link ? ` ${r.deviation.link}` : ""}`,
        )} | ${escapeMarkdown((r.specRefs ?? []).join(", "))} |`,
      );
    }
    if (rows.length > MAX_ROWS) {
      out.push(``, `and ${rows.length - MAX_ROWS} more`);
    }
    out.push(``);
  }
  const stale = result.staleDeviations ?? [];
  if (stale.length > 0) {
    out.push(
      `### Stale deviations (${stale.length})`,
      ``,
      `These listed templates now pass: remove their entries from the ledger.`,
      ``,
      ...stale.map((d) => `- ${escapeMarkdown(d.template)}`),
      ``,
    );
  }
  return out.join("\n");
}
