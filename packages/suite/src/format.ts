import {
  problemAssertions,
  failOnSkipReason,
  skipReport,
  type SuiteResult,
  type TemplateResult,
} from "./runSuite";
import {
  defaultRedactor,
  redactResult,
  redactTemplateResult,
  type Redactor,
} from "./redact";
import { staleDeviationReason } from "./deviations";
import { escapeControl as esc } from "./terminal";

const LABEL = {
  PASS: "PASS",
  FAIL: "FAIL",
  WARN: "WARN",
  SKIP: "SKIP",
  KNOWN: "KNOWN",
} as const;

/** One line (plus problem lines) for a finished template. */
export function formatResultLine(
  template: TemplateResult,
  redact: Redactor = defaultRedactor,
): string {
  const result = redactTemplateResult(template, redact);
  const seconds = (result.durationMs / 1000).toFixed(1);
  const lines = [
    `${LABEL[result.outcome]}  ${esc(result.templateId)}  (${seconds} s)${
      result.reason ? `  ${esc(result.reason)}` : ""
    }`,
  ];
  if (result.deviation !== undefined) {
    lines.push(
      `      known deviation (${result.deviation.expected}): ${esc(result.deviation.reason.trim())}${
        result.deviation.link ? ` ${esc(result.deviation.link)}` : ""
      }`,
    );
  }
  if (result.outcome !== "PASS" && result.specRefs !== undefined) {
    lines.push(`      requirements: ${result.specRefs.map(esc).join(", ")}`);
  }
  for (const a of problemAssertions(result)) {
    lines.push(
      `      - ${esc(a.id)} [${a.severity}]${a.detail ? `: ${esc(a.detail)}` : ""}`,
    );
  }
  return lines.join("\n");
}

/** The totals and the setup error, printed once at the end. */
export function formatSummary(
  suite: SuiteResult,
  redact: Redactor = defaultRedactor,
): string {
  const result = redactResult(suite, redact);
  const s = result.summary;
  const lines = [
    `${result.version} against ${esc(result.csms)}: ${s.pass} passed, ${s.fail} failed, ${s.warn} warned, ${s.skip} skipped${
      s.known === undefined ? "" : `, ${s.known} known deviation(s)`
    }`,
  ];
  for (const d of result.staleDeviations ?? []) {
    lines.push(
      `WARNING: ${esc(d.template)} now passes: remove its entry from the deviations ledger.`,
    );
  }
  const staleGate = staleDeviationReason(
    result.staleDeviations,
    result.failOnStaleDeviation,
  );
  if (staleGate !== undefined) lines.push(`FAILED by ${esc(staleGate)}.`);
  const skips = skipReport(result);
  if (skips.skipped > 0) {
    lines.push(
      `WARNING: ${skips.skipped} of ${skips.total} templates were SKIPPED, so this run does not cover them.`,
      ...skips.reasons
        .slice(0, 5)
        .map((g) => `  ${g.count} x ${esc(g.reason)}`),
    );
    if (skips.reasons.length > 5) {
      lines.push(`  and ${skips.reasons.length - 5} more reasons`);
    }
  }
  const gated = failOnSkipReason(result);
  if (gated !== undefined) lines.push(`FAILED by ${esc(gated)}.`);
  if (result.setupError !== undefined) {
    lines.push(
      `Setup error: ${esc(result.setupError)}`,
      "The run was not completed.",
    );
  }
  return lines.join("\n");
}

/** The whole terminal output, for callers that did not stream. */
export function formatTerminal(
  result: SuiteResult,
  redact: Redactor = defaultRedactor,
): string {
  return `${[
    ...result.results.map((r) => formatResultLine(r, redact)),
    formatSummary(result, redact),
  ].join("\n")}\n`;
}

/** The `--json` object: one per run, without transcripts. */
export function toJsonReport(
  suite: SuiteResult,
  redact: Redactor = defaultRedactor,
): Record<string, unknown> {
  const result = redactResult(suite, redact);
  return {
    version: result.version,
    csms: result.csms,
    summary: result.summary,
    coverage: {
      selected: result.results.length,
      evaluated: result.results.length - result.summary.skip,
      skipped: result.summary.skip,
    },
    results: result.results.map((r) => ({
      templateId: r.templateId,
      outcome: r.outcome,
      ...(r.run ? { verdict: r.run.verdict, runId: r.run.runId } : {}),
      ...(r.reason === undefined ? {} : { reason: r.reason }),
      ...(r.outcome === "SKIP" && r.reason !== undefined
        ? { skipReason: r.reason }
        : {}),
      durationMs: r.durationMs,
      ...(r.specRefs === undefined ? {} : { specRefs: r.specRefs }),
      ...(r.deviation === undefined ? {} : { deviation: r.deviation }),
      assertions: problemAssertions(r).map((a) => ({
        id: a.id,
        type: a.type,
        severity: a.severity,
        status: a.status,
        ...(a.detail === undefined ? {} : { detail: a.detail }),
      })),
    })),
    ...(result.setupError === undefined
      ? {}
      : { setupError: result.setupError }),
    ...(result.failOnSkip === true
      ? { failOnSkip: true, exitReason: failOnSkipReason(result) }
      : {}),
    ...(result.staleDeviations === undefined
      ? {}
      : { staleDeviations: result.staleDeviations }),
    ...(staleDeviationReason(
      result.staleDeviations,
      result.failOnStaleDeviation,
    ) === undefined
      ? {}
      : {
          failOnStaleDeviation: true,
          staleExitReason: staleDeviationReason(
            result.staleDeviations,
            result.failOnStaleDeviation,
          ),
        }),
  };
}

export function formatJson(
  result: SuiteResult,
  redact: Redactor = defaultRedactor,
): string {
  return `${JSON.stringify(toJsonReport(result, redact))}\n`;
}
