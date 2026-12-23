import { describe, expect, it } from "vitest";

import type { StateHistoryEntry } from "../../../domain/services/StateSnapshot";
import type { ValidationLevel } from "../../../domain/services/ValidationResult";
import { StateHistory } from "../StateHistory";

// Entries carry explicit timestamps; StateHistory never reads the clock itself.
const T0 = Date.UTC(2026, 11, 24, 10, 0, 0);
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

function entry(
  n: number,
  over: Partial<StateHistoryEntry> & { level?: ValidationLevel } = {},
): StateHistoryEntry {
  const { level = "OK", ...rest } = over;
  return {
    id: `e${n}`,
    timestamp: at(n),
    entity: "connector",
    entityId: 1,
    transitionType: "status",
    fromState: "Available",
    toState: "Preparing",
    context: { source: "UI", timestamp: at(n) },
    validationResult: { level },
    success: true,
    ...rest,
  };
}

describe("StateHistory.export", () => {
  // BUG TT-C1 (see findings/t-top20-bugs.md)
  it.fails(
    "escapes a double quote inside a field by doubling it (RFC 4180 section 2 rule 7)",
    () => {
      const history = new StateHistory();
      history.recordTransition(
        entry(0, { success: false, errorMessage: 'bad "state" here' }),
      );
      const [, row] = history.export("csv").split("\n");
      // RFC 4180 2.7: a quote inside an escaped field is preceded by another quote.
      expect(row.endsWith(',"bad ""state"" here"')).toBe(true);
    },
  );

  // BUG TT-C1: fields are wrapped in quotes without doubling inner quotes.
  it.fails("round-trips a quoted errorMessage through a CSV parser", () => {
    const history = new StateHistory();
    history.recordTransition(
      entry(0, { success: false, errorMessage: 'say "hi", ok' }),
    );
    const [, row] = history.export("csv").split("\n");
    const fields = parseCsvRow(row);
    expect(fields[10]).toBe('say "hi", ok');
    expect(fields).toHaveLength(11);
  });

  it("writes the documented header and one quoted row per entry", () => {
    const history = new StateHistory();
    history.recordTransition(entry(0));
    history.recordTransition(
      entry(1, { entity: "chargePoint", entityId: undefined }),
    );
    const lines = history.export("csv").split("\n");
    expect(lines[0]).toBe(
      "id,timestamp,entity,entityId,transitionType,fromState,toState,source,success,validationLevel,errorMessage",
    );
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(
      `"e0","${at(0).toISOString()}","connector","1","status","Available","Preparing","UI","true","OK",""`,
    );
    expect(parseCsvRow(lines[2])[3]).toBe("");
  });

  it("exports JSON that round-trips the entries", () => {
    const history = new StateHistory();
    history.recordTransition(entry(0, { errorMessage: 'a "q"' }));
    history.recordTransition(entry(1, { transitionType: "error" }));
    const parsed = JSON.parse(history.export("json")) as Array<
      Record<string, unknown>
    >;
    expect(parsed.map((e) => e.id)).toEqual(["e0", "e1"]);
    expect(parsed[0].errorMessage).toBe('a "q"');
    expect(parsed[0].timestamp).toBe(at(0).toISOString());
  });

  it("throws on an unsupported format", () => {
    const history = new StateHistory();
    expect(() => history.export("xml" as "json")).toThrow(
      "Unsupported export format: xml",
    );
  });
});

describe("StateHistory.getStatistics", () => {
  it("counts transitions by entity key and by type", () => {
    const history = new StateHistory();
    history.recordTransition(entry(0, { entityId: 1 }));
    history.recordTransition(
      entry(1, { entityId: 1, transitionType: "error" }),
    );
    history.recordTransition(entry(2, { entityId: 2 }));
    history.recordTransition(
      entry(3, { entity: "chargePoint", entityId: undefined }),
    );
    const stats = history.getStatistics();
    expect(stats.totalTransitions).toBe(4);
    expect(stats.transitionsByEntity).toEqual({
      "connector-1": 2,
      "connector-2": 1,
      chargePoint: 1,
    });
    expect(stats.transitionsByType).toEqual({ status: 3, error: 1 });
  });

  it("counts failed or ERROR entries as errors and WARNING entries as warnings", () => {
    const history = new StateHistory();
    history.recordTransition(entry(0, { level: "ERROR" }));
    history.recordTransition(entry(1, { success: false }));
    history.recordTransition(entry(2, { level: "WARNING" }));
    history.recordTransition(entry(3, { level: "WARNING" }));
    history.recordTransition(entry(4));
    const stats = history.getStatistics();
    expect(stats.errorCount).toBe(2);
    expect(stats.warningCount).toBe(2);
  });

  it("derives transitions per minute from the first to the last timestamp", () => {
    const history = new StateHistory();
    expect(history.getStatistics().averageTransitionsPerMinute).toBe(0);
    history.recordTransition(entry(0));
    history.recordTransition(entry(1));
    history.recordTransition(entry(2));
    history.recordTransition(entry(4));
    // 4 transitions over 4 minutes
    expect(history.getStatistics().averageTransitionsPerMinute).toBeCloseTo(1);
  });
});

describe("StateHistory.cleanup / ring buffer / getLatestEntry", () => {
  it("drops the oldest entry once maxEntries is exceeded", () => {
    const history = new StateHistory(3);
    for (let i = 0; i < 5; i++) history.recordTransition(entry(i));
    expect(history.count).toBe(3);
    expect(history.getHistory().map((e) => e.id)).toEqual(["e2", "e3", "e4"]);
  });

  it("cleanup(olderThan) removes older entries and moves the start of the rate window", () => {
    const history = new StateHistory();
    for (let i = 0; i < 4; i++) history.recordTransition(entry(i * 2)); // 0,2,4,6 min
    history.cleanup(at(3));
    expect(history.getHistory().map((e) => e.id)).toEqual(["e4", "e6"]);
    // window now 4..6 min: 2 transitions / 2 min
    expect(history.getStatistics().averageTransitionsPerMinute).toBeCloseTo(1);
  });

  it("cleanup removing everything resets the history so a new first entry restarts the window", () => {
    const history = new StateHistory();
    history.recordTransition(entry(0));
    history.cleanup(at(10));
    expect(history.count).toBe(0);
    history.recordTransition(entry(20));
    history.recordTransition(entry(21));
    expect(history.getStatistics().averageTransitionsPerMinute).toBeCloseTo(2);
  });

  it("getLatestEntry returns the newest entry of the entity, filtered by connector id", () => {
    const history = new StateHistory();
    expect(history.getLatestEntry("chargePoint")).toBeNull();
    history.recordTransition(entry(0, { entityId: 1 }));
    history.recordTransition(entry(1, { entityId: 2 }));
    history.recordTransition(entry(2, { entityId: 1 }));
    history.recordTransition(
      entry(3, { entity: "chargePoint", entityId: undefined }),
    );
    expect(history.getLatestEntry("connector", 1)?.id).toBe("e2");
    expect(history.getLatestEntry("connector", 2)?.id).toBe("e1");
    expect(history.getLatestEntry("connector")?.id).toBe("e2");
    expect(history.getLatestEntry("chargePoint")?.id).toBe("e3");
    expect(history.getLatestEntry("connector", 9)).toBeNull();
  });
});

/** Minimal RFC 4180 row parser (quoted fields, doubled quotes). */
function parseCsvRow(row: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= row.length) {
    let field = "";
    if (row[i] === '"') {
      i++;
      for (;;) {
        if (i >= row.length) break;
        if (row[i] === '"' && row[i + 1] === '"') {
          field += '"';
          i += 2;
        } else if (row[i] === '"') {
          i++;
          break;
        } else field += row[i++];
      }
    } else {
      while (i < row.length && row[i] !== ",") field += row[i++];
    }
    out.push(field);
    i++; // skip comma
  }
  return out;
}
