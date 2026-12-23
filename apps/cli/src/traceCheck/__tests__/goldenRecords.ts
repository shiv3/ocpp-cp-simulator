// Golden wire fixture lines (packages/core/src/test/goldenWire/normalize.ts)
// as trace v1.1 records, for the invariant checker. A masked `<ts>` stays a
// string the checker reads as "no time"; a strict fixture's
// `<ts+2s 9999-...>` becomes a real time 2 s after an arbitrary origin.
import type { InvariantRecord } from "@ocpp-cp-simulator/trace/invariants/types";

const ORIGIN = Date.parse("2030-01-01T00:00:00.000Z");
const STRICT_TS = /^<ts([+-])(\d+)s [^>]*>$/;

interface GoldenLine {
  readonly d: "CP>" | "CSMS>";
  readonly k: "call" | "result" | "error" | "raw";
  readonly id: string;
  readonly a?: string;
  readonly p?: unknown;
}

const KIND = {
  call: "CALL",
  result: "CALLRESULT",
  error: "CALLERROR",
} as const;

function untime(value: unknown): unknown {
  if (typeof value === "string") {
    const m = STRICT_TS.exec(value);
    if (!m) return value;
    const s = Number(m[2]) * (m[1] === "-" ? -1 : 1);
    return new Date(ORIGIN + s * 1000).toISOString();
  }
  if (Array.isArray(value)) return value.map(untime);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, untime(v)]),
    );
  }
  return value;
}

export function ocppVersionOfFixture(name: string): string {
  if (name.startsWith("201-")) return "2.0.1";
  if (name.startsWith("21-")) return "2.1";
  return "1.6";
}

export function goldenToRecords(
  name: string,
  lines: readonly string[],
): InvariantRecord[] {
  const ocppVersion = ocppVersionOfFixture(name);
  const actions = new Map<string, string>();
  const out: InvariantRecord[] = [];
  for (const text of lines) {
    const line = JSON.parse(text) as GoldenLine;
    if (line.k === "raw") continue;
    const direction = line.d === "CP>" ? "cp-to-csms" : "csms-to-cp";
    if (line.k === "call" && line.a)
      actions.set(`${direction}|${line.id}`, line.a);
    const callDirection = line.d === "CP>" ? "csms-to-cp" : "cp-to-csms";
    const action =
      line.k === "call" ? line.a : actions.get(`${callDirection}|${line.id}`);
    out.push({
      ocppVersion,
      chargePointId: "CP-GOLDEN",
      direction,
      messageType: KIND[line.k],
      messageId: line.id,
      ...(action !== undefined ? { action } : {}),
      payload: untime(line.p),
    });
  }
  return out;
}
