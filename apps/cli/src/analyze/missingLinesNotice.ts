import type { Session } from "@ocpp-debugkit/toolkit/core";
import type { MissingLogLines } from "@ocpp-cp-simulator/trace/missingLogLines";

/** Why findings of a `--from-daemon` run may be marked uncertain. */
export function missingLinesNotice({ dropped }: MissingLogLines): string {
  return (
    (dropped
      ? `the daemon has dropped ${dropped} older log lines of this charge point`
      : "the log of this charge point was cleared") +
    ". Findings that may rest on them are marked uncertain. " +
    "Start the daemon with --trace-output for a full history."
  );
}

const cutSessionLine = (s: Session): string =>
  `${s.sessionId} (transaction ${s.transactionId}) began before the first ` +
  "line kept: its start and duration are uncertain.";

/** Puts the notice above everything else in a report. */
export function prependNotice(
  report: string,
  format: "html" | "markdown",
  missing: MissingLogLines,
  cutSessions: readonly Session[],
): string {
  const lines = [
    `Incomplete: ${missingLinesNotice(missing)}`,
    ...cutSessions.map(cutSessionLine),
  ];
  if (format === "markdown") {
    return `${lines.map((line) => `> ${line}`).join("\n>\n")}\n\n${report}`;
  }
  // The texts hold numbers and fixed words only.
  const block = lines.map((line) => `<p><strong>${line}</strong></p>`).join("");
  const body = /<body[^>]*>/.exec(report);
  if (!body) return block + report;
  const at = body.index + body[0].length;
  return report.slice(0, at) + block + report.slice(at);
}
