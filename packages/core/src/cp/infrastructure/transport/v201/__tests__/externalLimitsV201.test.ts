import { describe, expect, it } from "vitest";
import {
  ExternalLimitError,
  ExternalLimitStore,
  type ExternalLimitLease,
  type ExternalLimitRequest,
} from "../../../../domain/charge-point/ExternalLimitStore";
import { VirtualClock } from "../../../../shared/clock";
import { StationTimers } from "../../../../domain/services/StationTimers";
import {
  externalProfileId,
  groupsOf,
  isSignificantChange,
  schedulesOf,
} from "../externalLimitsV201";

const START = Date.UTC(2030, 0, 1);

function lease(over: Partial<ExternalLimitLease>): ExternalLimitLease {
  return {
    connectorId: 1,
    source: "ems",
    side: "grid",
    setAt: START,
    validUntil: START + 60_000,
    ...over,
  };
}

describe("isSignificantChange (SC.03, LimitChangeSignificance)", () => {
  it("a limit that appears or disappears is always significant", () => {
    expect(isSignificantChange(undefined, 6000, 50)).toBe(true);
    expect(isSignificantChange(6000, undefined, 50)).toBe(true);
    expect(isSignificantChange(Infinity, 6000, 50)).toBe(true);
    expect(isSignificantChange(undefined, Infinity, 0)).toBe(false);
  });

  it("more than the percentage of the previous value, not equal to it", () => {
    expect(isSignificantChange(6000, 6000, 0)).toBe(false);
    expect(isSignificantChange(6000, 6001, 0)).toBe(true);
    // 10 % of 6000 = 600: exactly 10 % is not more than 10 %.
    expect(isSignificantChange(6000, 5400, 10)).toBe(false);
    expect(isSignificantChange(6000, 5399, 10)).toBe(true);
    expect(isSignificantChange(6000, 6601, 10)).toBe(true);
    expect(isSignificantChange(0, 1, 99)).toBe(true);
  });
});

describe("groupsOf", () => {
  it("groups by limitSource (absent: EMS), the tightest W and A of each", () => {
    const groups = groupsOf([
      lease({ source: "a", maxPowerW: 7000 }),
      lease({ source: "b", maxPowerW: 6000, setAt: START + 5 }),
      lease({ source: "c", maxCurrentA: 16, limitSource: "EMS" }),
      lease({
        source: "dso",
        maxPowerW: 4000,
        limitSource: "SO",
        gridCritical: true,
        validUntil: null,
      }),
    ]);
    expect(groups).toEqual([
      {
        limitSource: "EMS",
        maxPowerW: 6000,
        maxCurrentA: 16,
        gridCritical: false,
        since: START + 5,
        until: START + 60_000,
      },
      {
        limitSource: "SO",
        maxPowerW: 4000,
        gridCritical: true,
        since: START,
        until: null,
      },
    ]);
  });
});

describe("schedulesOf / externalProfileId", () => {
  it("negative ids unique per EVSE and source (K11.FR.06 recommendation)", () => {
    const ids = [1, 2, 3].flatMap((evse) =>
      (["EMS", "SO", "Other"] as const).map((k) => externalProfileId(evse, k)),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id < 0)).toBe(true);
    expect(externalProfileId(1, "EMS")).toBe(-4);
  });

  it("one constant period per capped unit, duration to the earliest lease end", () => {
    const [group] = groupsOf([
      lease({ maxPowerW: 6000, maxCurrentA: 16, validUntil: START + 90_500 }),
    ]);
    expect(schedulesOf(group!, -4)).toEqual([
      {
        id: -4,
        startSchedule: "2030-01-01T00:00:00.000Z",
        duration: 91,
        chargingRateUnit: "W",
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 6000 }],
      },
      {
        id: -1_000_004,
        startSchedule: "2030-01-01T00:00:00.000Z",
        duration: 91,
        chargingRateUnit: "A",
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 16 }],
      },
    ]);
    const [held] = groupsOf([lease({ maxPowerW: 1, validUntil: null })]);
    expect(schedulesOf(held!, -4)[0]).not.toHaveProperty("duration");
  });
});

describe("ExternalLimitStore limitSource / gridCritical", () => {
  const store = () => {
    const clock = new VirtualClock({ start: START });
    return new ExternalLimitStore(clock, new StationTimers(clock), () => true);
  };

  it("keeps them on the lease and its fallback", () => {
    const s = store();
    const set = s.set({
      connectorId: 1,
      source: "dso",
      maxPowerW: 5000,
      limitSource: "SO",
      gridCritical: true,
      onExpiry: { maxPowerW: 1000 },
    });
    expect(set).toMatchObject({ limitSource: "SO", gridCritical: true });
    const plain = s.set({ connectorId: 1, source: "ems", maxPowerW: 5000 });
    expect(plain).not.toHaveProperty("limitSource");
    expect(plain).not.toHaveProperty("gridCritical");
  });

  it("refuses CSO (K11.FR.05, K12.FR.04) and non-boolean gridCritical", () => {
    const s = store();
    const refused = (request: Partial<ExternalLimitRequest>) => {
      try {
        s.set({ connectorId: 1, source: "x", maxPowerW: 1, ...request });
      } catch (e) {
        return e instanceof ExternalLimitError ? e.code : "other";
      }
      return undefined;
    };
    expect(refused({ limitSource: "CSO" as unknown as "EMS" })).toBe(
      "invalid_params",
    );
    expect(refused({ gridCritical: "yes" as unknown as boolean })).toBe(
      "invalid_params",
    );
  });
});
