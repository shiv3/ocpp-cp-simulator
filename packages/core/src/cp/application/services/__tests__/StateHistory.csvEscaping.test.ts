import { describe, expect, it } from "vitest";

import type { StateHistoryEntry } from "../../../domain/services/StateSnapshot";
import { StateHistory } from "../StateHistory";

function entry(errorMessage?: string): StateHistoryEntry {
  return {
    id: "id-1",
    timestamp: new Date("2026-01-02T03:04:05.000Z"),
    entity: "connector",
    entityId: 1,
    transitionType: "status",
    fromState: "Available",
    toState: "Faulted",
    context: { source: "test" },
    validationResult: { level: "error" },
    success: false,
    errorMessage,
  } as unknown as StateHistoryEntry;
}

/** Minimal RFC 4180 parser: quoted fields, doubled quotes, CRLF/LF records. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  row.push(field);
  rows.push(row);
  return rows;
}

describe("StateHistory.export csv escaping (RFC 4180)", () => {
  it("doubles double quotes inside a field", () => {
    const h = new StateHistory();
    h.recordTransition(entry('said "stop" twice'));
    const csv = h.export("csv");
    expect(csv).toContain('"said ""stop"" twice"');
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[1][10]).toBe('said "stop" twice');
  });

  it("keeps commas and newlines inside one quoted field", () => {
    const h = new StateHistory();
    const message = 'a,b\nc "d", e\r\nf';
    h.recordTransition(entry(message));
    const rows = parseCsv(h.export("csv"));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveLength(11);
    expect(rows[1][10]).toBe(message);
    expect(rows[1][0]).toBe("id-1");
  });

  it("writes an empty quoted field when there is no error message", () => {
    const h = new StateHistory();
    h.recordTransition(entry());
    const rows = parseCsv(h.export("csv"));
    expect(rows[1]).toHaveLength(11);
    expect(rows[1][10]).toBe("");
  });

  it("rejects an unsupported format", () => {
    expect(() => new StateHistory().export("xml" as "csv")).toThrow(
      "Unsupported export format: xml",
    );
  });
});
