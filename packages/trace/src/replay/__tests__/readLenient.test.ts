import { describe, expect, it } from "vitest";
import { readTraceText } from "../../invariants/readTraceText";

const good = JSON.stringify({
  direction: "cp-to-csms",
  messageType: "CALL",
  messageId: "1",
  action: "Heartbeat",
});
// what a recorder writes for a frame that is not OCPP-J: no messageType, meta.malformed
const odd = JSON.stringify({
  schemaVersion: "1.1",
  direction: "cp-to-csms",
  raw: "garbage",
  meta: { malformed: "not JSON" },
});

describe("readTraceText lenient", () => {
  it("fails on such a line by default (trace check keeps its strictness)", () => {
    expect(readTraceText(`${good}\n${odd}\n`).ok).toBe(false);
  });
  it("leaves the line out and counts it", () => {
    const r = readTraceText(`${good}\n${odd}\n${good}\n`, { lenient: true });
    expect(r.ok && r.records).toHaveLength(2);
    expect(r.ok && r.skipped).toBe(1);
    const arr = readTraceText(`[${good},${odd}]`, { lenient: true });
    expect(arr.ok && arr.skipped).toBe(1);
  });
  it("still fails on a line that is not JSON", () => {
    expect(readTraceText(`${good}\nnot json\n`, { lenient: true }).ok).toBe(
      false,
    );
  });
});
