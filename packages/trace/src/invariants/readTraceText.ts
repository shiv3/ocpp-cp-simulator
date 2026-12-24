/**
 * Reads a trace file's text: JSON Lines of v1.1 records (`--trace-output`),
 * or one JSON array of records. Blank lines are skipped; a line that is not
 * a record is reported with its line number instead of being dropped.
 */
import type { InvariantRecord } from "./types";

export type ReadTraceResult =
  | { readonly ok: true; readonly records: InvariantRecord[] }
  | { readonly ok: false; readonly message: string };

function isRecord(v: unknown): v is InvariantRecord {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.direction === "string" && typeof r.messageType === "string";
}

export function readTraceText(text: string): ReadTraceResult {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        ok: false,
        message: `not JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!Array.isArray(parsed))
      return { ok: false, message: "expected an array of trace records" };
    const bad = parsed.findIndex((r) => !isRecord(r));
    if (bad >= 0)
      return {
        ok: false,
        message: `element ${bad} is not a trace record (direction and messageType are required)`,
      };
    return { ok: true, records: parsed as InvariantRecord[] };
  }
  const records: InvariantRecord[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, message: `line ${i + 1}: not JSON` };
    }
    if (!isRecord(parsed)) {
      return {
        ok: false,
        message: `line ${i + 1}: not a trace record (direction and messageType are required)`,
      };
    }
    records.push(parsed);
  }
  return { ok: true, records };
}
