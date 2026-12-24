/** Human-readable text of a {@link CheckResult}, for the CLI. */
import { INVARIANT_IDS, type CheckResult } from "./types";

export function formatResult(
  result: CheckResult,
  maxPerInvariant = 20,
): string {
  const lines: string[] = [];
  lines.push(
    result.ok
      ? `OK: no invariant violated in ${result.records} records`
      : `FAIL: ${result.violations.length} violation(s) in ${result.records} records`,
  );
  lines.push("");
  const width = Math.max(...INVARIANT_IDS.map((id) => id.length));
  for (const id of INVARIANT_IDS) {
    const s = result.summary[id];
    lines.push(
      `  ${id.padEnd(width)}  checked ${String(s.checked).padStart(5)}  violations ${String(s.violations).padStart(4)}  not evaluated ${s.notEvaluated}`,
    );
  }
  for (const id of INVARIANT_IDS) {
    const list = result.violations.filter((v) => v.invariant === id);
    if (list.length === 0) continue;
    lines.push("", `${id} (${list.length})`, `  rule: ${list[0].rule}`);
    for (const v of list.slice(0, maxPerInvariant)) {
      const where = [
        v.chargePointId !== undefined ? `cp ${v.chargePointId}` : undefined,
        v.connectorId !== undefined ? `connector ${v.connectorId}` : undefined,
      ]
        .filter(Boolean)
        .join(", ");
      const at = v.records.map((r) => `#${r.index + 1}`).join(" ");
      lines.push(
        `  - ${v.message}${where ? ` [${where}]` : ""} (records ${at})`,
      );
    }
    if (list.length > maxPerInvariant) {
      lines.push(
        `  ... ${list.length - maxPerInvariant} more (use --json for all)`,
      );
    }
  }
  return lines.join("\n") + "\n";
}
