// The invariant checker (#1227) over every golden wire fixture
// (packages/core/src/test/goldenWire/fixtures). The fixtures mask timestamps
// (`<ts>`), so the time-based checks run only where a strict fixture keeps
// them; the order, register, status and phase checks run everywhere. A change
// that makes a recorded transcript break physics or protocol order fails here
// even before its fixture is re-recorded.
import { describe, expect, test } from "bun:test";
import {
  fixtureNames,
  readFixture,
} from "@ocpp-cp-simulator/core/test/goldenWire/golden";
import { checkTraceInvariants } from "@ocpp-cp-simulator/trace/invariants/checkTraceInvariants";
import {
  INVARIANT_IDS,
  type InvariantId,
} from "@ocpp-cp-simulator/trace/invariants/types";
import { goldenToRecords } from "./goldenRecords";

/**
 * Fixtures that violate an invariant today, with the invariant and why. The
 * invariant is not relaxed: the fixture is checked with it left out, and a
 * separate test asserts that it still fails, so a fix must remove the entry.
 */
const KNOWN_VIOLATIONS: Readonly<
  Record<string, { invariant: InvariantId; why: string }>
> = {
  "16-offline-flush-order": {
    invariant: "energy.integral",
    why: "the scenario auto-meter adds a fixed 100 Wh per 1 s tick (360 kW) while the samples report 150000 W: without a finite schedule or charger cap the increment is not bounded by the reported power",
  },
};

const names = fixtureNames();

describe("golden wire fixtures satisfy the trace invariants (#1227)", () => {
  test("there are fixtures to check", () => {
    expect(names.length).toBeGreaterThan(400);
  });

  test("every fixture, except the listed known violations", () => {
    const failures: string[] = [];
    const checked = Object.fromEntries(
      INVARIANT_IDS.map((id) => [id, 0]),
    ) as Record<InvariantId, number>;
    for (const name of names) {
      const known = KNOWN_VIOLATIONS[name];
      const only = known
        ? INVARIANT_IDS.filter((id) => id !== known.invariant)
        : undefined;
      const result = checkTraceInvariants(
        goldenToRecords(name, readFixture(name)!),
        only ? { only } : {},
      );
      for (const id of INVARIANT_IDS) checked[id] += result.summary[id].checked;
      for (const v of result.violations) {
        failures.push(
          `${name}: ${v.invariant}: ${v.message} (records ${v.records.map((r) => r.index + 1).join(", ")})`,
        );
      }
    }
    expect(failures).toEqual([]);
    // Not vacuous: the invariants that need no timestamps ran on many fixtures.
    expect(checked["status.transition"]).toBeGreaterThan(1000);
    expect(checked["transaction.order"]).toBeGreaterThan(200);
    expect(checked["energy.monotonic"]).toBeGreaterThan(200);
    expect(checked["electrical.phases"]).toBeGreaterThan(10);
  });

  test.each(Object.entries(KNOWN_VIOLATIONS))(
    "%s still violates its listed invariant (remove the entry once fixed)",
    (name, known) => {
      expect(names).toContain(name);
      const result = checkTraceInvariants(
        goldenToRecords(name, readFixture(name)!),
        { only: [known.invariant] },
      );
      expect(result.summary[known.invariant].violations).toBeGreaterThan(0);
    },
  );
});
