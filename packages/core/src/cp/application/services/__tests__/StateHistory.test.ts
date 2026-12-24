import { describe, expect, it } from "vitest";

import type { StateHistoryEntry } from "../../../domain/services/StateSnapshot";
import { StateHistory } from "../StateHistory";

let n = 0;
function entry(over: Partial<StateHistoryEntry> = {}): StateHistoryEntry {
  n += 1;
  return {
    id: `e${n}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, n)),
    entity: "connector",
    entityId: 1,
    transitionType: "status",
    fromState: "Available",
    toState: "Preparing",
    context: { source: "ocpp" } as StateHistoryEntry["context"],
    validationResult: { level: "OK" } as StateHistoryEntry["validationResult"],
    success: true,
    ...over,
  };
}

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const of = (list: StateHistoryEntry[]) => list.map((e) => e.id);

describe("StateHistory bounds", () => {
  it("drops the oldest entry once it holds more than its maximum", () => {
    const h = new StateHistory(3);
    const all = [entry(), entry(), entry(), entry()];
    all.forEach((e) => h.recordTransition(e));
    expect(h.count).toBe(3);
    expect(of(h.getHistory())).toEqual(of(all.slice(1)));
  });

  it("clear empties it", () => {
    const h = new StateHistory();
    h.recordTransition(entry());
    h.clear();
    expect(h.count).toBe(0);
    expect(h.getHistory()).toEqual([]);
    expect(h.getStatistics().averageTransitionsPerMinute).toBe(0);
  });
});

describe("StateHistory.getHistory", () => {
  const build = () => {
    const h = new StateHistory();
    const a = entry({
      entity: "chargePoint",
      entityId: undefined,
      timestamp: at(1),
      transitionType: "availability",
    });
    const b = entry({ entityId: 1, timestamp: at(2) });
    const c = entry({
      entityId: 2,
      timestamp: at(3),
      transitionType: "transaction",
    });
    const d = entry({ entityId: 1, timestamp: at(4), transitionType: "error" });
    [a, b, c, d].forEach((e) => h.recordTransition(e));
    return { h, a, b, c, d };
  };

  it("returns a copy of everything, oldest first, without options", () => {
    const { h, a, b, c, d } = build();
    const list = h.getHistory();
    expect(of(list)).toEqual(of([a, b, c, d]));
    list.pop();
    expect(h.count).toBe(4);
  });

  it("filters by entity, entity id and transition type, all together", () => {
    const { h, a, b, c, d } = build();
    expect(of(h.getHistory({ entity: "chargePoint" }))).toEqual([a.id]);
    expect(of(h.getHistory({ entity: "connector", entityId: 1 }))).toEqual([
      b.id,
      d.id,
    ]);
    expect(of(h.getHistory({ transitionType: "transaction" }))).toEqual([c.id]);
    expect(
      of(
        h.getHistory({
          entity: "connector",
          entityId: 1,
          transitionType: "error",
        }),
      ),
    ).toEqual([d.id]);
  });

  it("filters by an inclusive time window", () => {
    const { h, b, c } = build();
    expect(
      of(h.getHistory({ fromTimestamp: at(2), toTimestamp: at(3) })),
    ).toEqual([b.id, c.id]);
    expect(h.getHistory({ fromTimestamp: at(10) })).toEqual([]);
  });

  it("keeps the latest N after filtering, and ignores a limit of 0 or less", () => {
    const { h, c, d } = build();
    expect(of(h.getHistory({ limit: 2 }))).toEqual([c.id, d.id]);
    expect(h.getHistory({ limit: 0 })).toHaveLength(4);
    expect(h.getHistory({ limit: -1 })).toHaveLength(4);
    expect(of(h.getHistory({ entity: "connector", limit: 1 }))).toEqual([d.id]);
  });
});

describe("StateHistory.getLatestEntry", () => {
  it("finds the newest entry of an entity, of a given connector, or null", () => {
    const h = new StateHistory();
    const cp = entry({ entity: "chargePoint", entityId: undefined });
    const c1 = entry({ entityId: 1 });
    const c2 = entry({ entityId: 2 });
    const c1b = entry({ entityId: 1 });
    [cp, c1, c2, c1b].forEach((e) => h.recordTransition(e));
    expect(h.getLatestEntry("chargePoint")?.id).toBe(cp.id);
    expect(h.getLatestEntry("connector")?.id).toBe(c1b.id);
    expect(h.getLatestEntry("connector", 2)?.id).toBe(c2.id);
    expect(h.getLatestEntry("connector", 9)).toBeNull();
    expect(new StateHistory().getLatestEntry("chargePoint")).toBeNull();
  });
});

describe("StateHistory.getStatistics", () => {
  it("counts transitions per entity and type, and failed or ERROR ones as errors", () => {
    const h = new StateHistory();
    h.recordTransition(entry({ entityId: 1, timestamp: at(0) }));
    h.recordTransition(
      entry({
        entityId: 1,
        timestamp: at(1),
        transitionType: "error",
        success: false,
      }),
    );
    h.recordTransition(
      entry({
        entityId: 2,
        timestamp: at(2),
        validationResult: { level: "ERROR" } as never,
      }),
    );
    h.recordTransition(
      entry({
        entity: "chargePoint",
        entityId: undefined,
        timestamp: at(4),
        validationResult: { level: "WARNING" } as never,
      }),
    );
    const s = h.getStatistics();
    expect(s.totalTransitions).toBe(4);
    expect(s.transitionsByEntity).toEqual({
      "connector-1": 2,
      "connector-2": 1,
      chargePoint: 1,
    });
    expect(s.transitionsByType).toEqual({ status: 3, error: 1 });
    expect(s.errorCount).toBe(2);
    expect(s.warningCount).toBe(1);
    // 4 transitions over 4 minutes.
    expect(s.averageTransitionsPerMinute).toBeCloseTo(1);
  });

  it("has a rate of 0 until time has passed between entries", () => {
    const h = new StateHistory();
    h.recordTransition(entry({ timestamp: at(5) }));
    expect(h.getStatistics().averageTransitionsPerMinute).toBe(0);
  });
});

describe("StateHistory.export", () => {
  it("exports JSON of the entries", () => {
    const h = new StateHistory();
    const e = entry();
    h.recordTransition(e);
    expect(JSON.parse(h.export("json"))).toEqual(
      JSON.parse(JSON.stringify([e])),
    );
  });

  it("exports CSV with a header, one quoted row per entry and the source and level columns", () => {
    const h = new StateHistory();
    h.recordTransition(
      entry({
        id: "x1",
        entityId: 3,
        timestamp: at(0),
        success: false,
        errorMessage: "boom",
      }),
    );
    const [header, row] = h.export("csv").split("\n");
    expect(header).toBe(
      "id,timestamp,entity,entityId,transitionType,fromState,toState,source,success,validationLevel,errorMessage",
    );
    expect(row).toBe(
      '"x1","2026-01-01T00:00:00.000Z","connector","3","status","Available","Preparing","ocpp","false","OK","boom"',
    );
  });

  it("throws on an unknown format", () => {
    expect(() => new StateHistory().export("xml" as never)).toThrow(
      /Unsupported export format/,
    );
  });
});

describe("StateHistory.cleanup", () => {
  it("drops entries older than a cutoff, and the rate starts from the oldest left", () => {
    const h = new StateHistory();
    [0, 1, 10, 12].forEach((m) =>
      h.recordTransition(entry({ timestamp: at(m) })),
    );
    h.cleanup(at(10));
    expect(h.count).toBe(2);
    // 2 transitions over 2 minutes from the new first entry.
    expect(h.getStatistics().averageTransitionsPerMinute).toBeCloseTo(1);
  });

  it("without a cutoff only trims to the maximum, and resets the first-entry time when empty", () => {
    const h = new StateHistory(2);
    h.recordTransition(entry({ timestamp: at(0) }));
    h.cleanup();
    expect(h.count).toBe(1);
    h.cleanup(at(100));
    expect(h.count).toBe(0);
    h.recordTransition(entry({ timestamp: at(200) }));
    h.recordTransition(entry({ timestamp: at(202) }));
    expect(h.getStatistics().averageTransitionsPerMinute).toBeCloseTo(1);
  });
});
