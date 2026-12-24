import { escapeXmlAttr, escapeXmlText } from "./escape";
import { frameLine, referencedFrames } from "./frames";
import { staleDeviationReason } from "./deviations";
import { isNotPassed } from "./outcome";
import { defaultRedactor, redactResult, type Redactor } from "./redact";
import { versionLabel } from "./select";
import {
  failOnSkipReason,
  type SuiteResult,
  type TemplateResult,
} from "./runSuite";

const seconds = (ms: number): string => (ms / 1000).toFixed(3);

function failureType(result: TemplateResult): string {
  if (result.timedOut || result.run?.timedOut) return "Timeout";
  if (result.run?.verdict === "BLOCKED") return "Blocked";
  if (result.run && result.run.assertions.some(isNotPassed)) {
    return "AssertionFailed";
  }
  return "RunFailed";
}

/** Failed assertions, then the frames they refer to, as plain text. */
function failureBody(result: TemplateResult): string {
  const lines: string[] = [];
  for (const a of result.run?.assertions.filter(isNotPassed) ?? []) {
    lines.push(
      `${a.id} [${a.severity}] ${a.description}${a.detail ? `: ${a.detail}` : ""}`,
    );
  }
  for (const e of result.run?.errors ?? []) lines.push(`error: ${e}`);
  if (result.specRefs !== undefined) {
    lines.push(`requirements: ${result.specRefs.join(", ")}`);
  }
  const frames = referencedFrames(result);
  if (frames.length > 0) {
    lines.push("", "Frames:");
    for (const f of frames) lines.push(frameLine(f));
  }
  return lines.join("\n");
}

function testcase(result: TemplateResult, classname: string): string {
  const open = `<testcase classname="${escapeXmlAttr(classname)}" name="${escapeXmlAttr(result.templateId)}" time="${seconds(result.durationMs)}"`;
  switch (result.outcome) {
    case "PASS":
      return `${open}/>`;
    case "SKIP":
      return `${open}><skipped message="${escapeXmlAttr(result.reason ?? "skipped")}"/></testcase>`;
    case "FAIL":
      return `${open}><failure message="${escapeXmlAttr(result.reason ?? "failed")}" type="${failureType(result)}">${escapeXmlText(failureBody(result))}</failure></testcase>`;
    case "KNOWN": {
      const d = result.deviation;
      const message = `known deviation (${d?.expected ?? "listed"}): ${(d?.reason ?? result.reason ?? "").trim()}${d?.link ? ` ${d.link}` : ""}`;
      return `${open}><skipped message="${escapeXmlAttr(message)}"/></testcase>`;
    }
    case "WARN": {
      const warned = (result.run?.assertions ?? []).filter(isNotPassed);
      const text = [
        `WARN: ${result.reason ?? "a warning-severity assertion failed"}`,
        ...warned.map(
          (a) => `${a.id}: ${a.description}${a.detail ? `: ${a.detail}` : ""}`,
        ),
        ...(result.specRefs === undefined
          ? []
          : [`requirements: ${result.specRefs.join(", ")}`]),
      ].join("\n");
      return `${open}><system-out>${escapeXmlText(text)}</system-out></testcase>`;
    }
  }
}

/**
 * The run as JUnit XML: one `<testsuite>` per OCPP version, one `<testcase>`
 * per template. FAIL has a `<failure>` with the failed assertions and the
 * frames they point at, SKIP a `<skipped>`, WARN passes with the warning in
 * `<system-out>`. A setup error is one extra testcase with an `<error>`, so a
 * CI viewer shows the run as red. Pure; the redactor is applied to the free-text
 * values first and the XML is escaped after, so no secret value can change the
 * markup or the counts.
 */
export function toJunit(
  suite: SuiteResult,
  redact: Redactor = defaultRedactor,
): string {
  const result = redactResult(suite, redact);
  const label = `OCPP ${versionLabel(result.version)}`;
  const cases = result.results.map((r) => testcase(r, label));
  const errors = result.setupError === undefined ? 0 : 1;
  const gated = failOnSkipReason(result);
  if (gated !== undefined) {
    cases.push(
      `<testcase classname="${escapeXmlAttr(label)}" name="skipped templates" time="0.000"><failure message="${escapeXmlAttr(gated)}" type="FailOnSkip">${escapeXmlText(gated)}</failure></testcase>`,
    );
  }
  const stale = staleDeviationReason(
    result.staleDeviations,
    result.failOnStaleDeviation,
  );
  if (stale !== undefined) {
    cases.push(
      `<testcase classname="${escapeXmlAttr(label)}" name="stale deviations" time="0.000"><failure message="${escapeXmlAttr(stale)}" type="StaleDeviation">${escapeXmlText(stale)}</failure></testcase>`,
    );
  }
  if (result.setupError !== undefined) {
    cases.push(
      `<testcase classname="${escapeXmlAttr(label)}" name="suite setup" time="0.000"><error message="${escapeXmlAttr(result.setupError)}" type="SetupError">${escapeXmlText(result.setupError)}</error></testcase>`,
    );
  }
  const s = result.summary;
  const gates = (gated === undefined ? 0 : 1) + (stale === undefined ? 0 : 1);
  const tests = result.results.length + errors + gates;
  const time = seconds(result.results.reduce((t, r) => t + r.durationMs, 0));
  const counts = `tests="${tests}" failures="${s.fail + gates}" errors="${errors}" time="${time}"`;
  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<testsuites name="ocpp-cp-sim suite" ${counts}>`,
    // `skipped` is an attribute of <testsuite> only; <testsuites> may not carry it.
    `<testsuite name="${escapeXmlAttr(label)}" ${counts} skipped="${s.skip + (s.known ?? 0)}">`,
    `<properties><property name="csms" value="${escapeXmlAttr(result.csms)}"/><property name="ocpp-version" value="${escapeXmlAttr(result.version)}"/><property name="skipped-templates" value="${s.skip} of ${result.results.length}"/></properties>`,
    ...cases,
    `</testsuite>`,
    `</testsuites>`,
    ``,
  ].join("\n");
  return xml;
}
