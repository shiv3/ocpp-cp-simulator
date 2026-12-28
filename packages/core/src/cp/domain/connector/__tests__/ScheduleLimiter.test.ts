import { describe, expect, it } from "vitest";

import {
  ChargingProfileKindType,
  ChargingProfilePurposeType,
  ChargingRateUnitType,
  OCPPStatus,
} from "../../types/OcppTypes";
import { ChargingProfileStore } from "../../charge-point/ChargingProfileStore";
import type { ActiveChargingProfile } from "../Connector";
import { ConnectorChargingProfiles } from "../ConnectorChargingProfiles";
import type { EVSettings } from "../EVSettings";
import type { Transaction } from "../Transaction";
import { ScheduleLimiter } from "../ScheduleLimiter";

const START = new Date("2026-01-01T00:00:00Z");

function profile(
  periods: ActiveChargingProfile["chargingSchedulePeriods"],
  over: Partial<ActiveChargingProfile> = {},
): ActiveChargingProfile {
  return {
    chargingProfileId: 1,
    connectorId: 1,
    stackLevel: 0,
    chargingProfilePurpose: ChargingProfilePurposeType.TxProfile,
    chargingProfileKind: ChargingProfileKindType.Relative,
    chargingRateUnit: ChargingRateUnitType.W,
    chargingSchedulePeriods: periods,
    ...over,
  };
}

function setup(
  opts: {
    tx?: ActiveChargingProfile | null;
    station?: ActiveChargingProfile | null;
    status?: OCPPStatus;
    inTransaction?: boolean;
  } = {},
) {
  const state = {
    now: new Date(START.getTime() + 10_000),
    tx: opts.tx === undefined ? null : opts.tx,
    station: opts.station === undefined ? null : opts.station,
    status: opts.status ?? OCPPStatus.Charging,
  };
  const emitted: Array<{ paused: boolean; watts: number }> = [];
  const limiter = new ScheduleLimiter({
    nowDate: () => state.now,
    getActiveChargingProfile: () => state.tx,
    stationProfiles: () =>
      ({ getActive: () => state.station }) as unknown as ChargingProfileStore,
    evSettings: () =>
      ({
        currentType: "AC",
        phases: 3,
        voltageV: 230,
      }) as unknown as EVSettings,
    transaction: () =>
      opts.inTransaction === false
        ? null
        : ({ startTime: START } as unknown as Transaction),
    canPause: () =>
      state.status === OCPPStatus.Charging ||
      state.status === OCPPStatus.SuspendedEVSE,
    emitScheduleLimitChange: (e) => void emitted.push(e),
  });
  return { limiter, state, emitted };
}

describe("ScheduleLimiter watt cap", () => {
  it("is uncapped without a profile", () => {
    const { limiter, emitted } = setup();
    expect(limiter.currentScheduleLimitWatts()).toBe(Infinity);
    expect(emitted).toEqual([]);
  });

  it("is uncapped for a Relative profile when there is no transaction to anchor it", () => {
    const { limiter } = setup({
      tx: profile([{ startPeriod: 0, limit: 5000 }]),
      inTransaction: false,
    });
    expect(limiter.currentScheduleLimitWatts()).toBe(Infinity);
  });

  it("follows the schedule period in force at the pinned instant", () => {
    const { limiter, state } = setup({
      tx: profile([
        { startPeriod: 0, limit: 11000 },
        { startPeriod: 60, limit: 3000 },
      ]),
    });
    expect(limiter.currentScheduleLimitWatts()).toBe(11000);
    state.now = new Date(START.getTime() + 61_000);
    expect(limiter.currentScheduleLimitWatts()).toBe(3000);
  });

  it("takes the tighter of the transaction profile and the station maximum", () => {
    const tx = profile([{ startPeriod: 0, limit: 11000 }]);
    const station = profile([{ startPeriod: 0, limit: 4000 }], {
      chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
      chargingProfileKind: ChargingProfileKindType.Absolute,
      startSchedule: "2026-01-01T00:00:00Z",
    } as Partial<ActiveChargingProfile>);
    const { limiter } = setup({ tx, station });
    expect(limiter.currentScheduleLimitWatts()).toBe(4000);
  });
});

// The scheduleLimitChange event moves the connector Charging <-> SuspendedEVSE
// when the limit crosses zero (1.6 §4.9: SuspendedEVSE when the EVSE offers no
// energy). It is edge-triggered: one event per real crossing.
describe("ScheduleLimiter scheduleLimitChange", () => {
  const stepDown = profile([
    { startPeriod: 0, limit: 7000 },
    { startPeriod: 60, limit: 0 },
    { startPeriod: 120, limit: 7000 },
  ]);

  it("announces the first resolve once and stays silent on repeats of the same state", () => {
    const { limiter, emitted } = setup({ tx: stepDown });
    limiter.currentScheduleLimitWatts();
    limiter.currentScheduleLimitWatts();
    limiter.scheduleConstraints();
    expect(emitted).toEqual([{ paused: false, watts: 7000 }]);
  });

  it("announces each crossing of the zero boundary, not each sample", () => {
    const { limiter, state, emitted } = setup({ tx: stepDown });
    limiter.currentScheduleLimitWatts();
    state.now = new Date(START.getTime() + 70_000);
    limiter.currentScheduleLimitWatts();
    limiter.currentScheduleLimitWatts();
    state.now = new Date(START.getTime() + 130_000);
    limiter.currentScheduleLimitWatts();
    expect(emitted).toEqual([
      { paused: false, watts: 7000 },
      { paused: true, watts: 0 },
      { paused: false, watts: 7000 },
    ]);
  });

  it("does not announce while the connector cannot act on it, and keeps the edge for later", () => {
    const { limiter, state, emitted } = setup({
      tx: stepDown,
      status: OCPPStatus.Preparing,
    });
    limiter.currentScheduleLimitWatts();
    expect(emitted).toEqual([]);
    state.status = OCPPStatus.Charging;
    limiter.currentScheduleLimitWatts();
    expect(emitted).toEqual([{ paused: false, watts: 7000 }]);
  });

  it("announces in SuspendedEVSE as well", () => {
    const { limiter, emitted } = setup({
      tx: stepDown,
      status: OCPPStatus.SuspendedEVSE,
    });
    limiter.currentScheduleLimitWatts();
    expect(emitted).toHaveLength(1);
  });

  it("disarms silently when the profile is withdrawn, so a fresh one is announced again", () => {
    const { limiter, state, emitted } = setup({ tx: stepDown });
    limiter.currentScheduleLimitWatts();
    state.tx = null;
    limiter.currentScheduleLimitWatts();
    expect(emitted).toHaveLength(1);
    state.tx = stepDown;
    limiter.currentScheduleLimitWatts();
    expect(emitted).toHaveLength(2);
  });

  it("disarms on a withdrawal seen in a status the listener ignores", () => {
    const { limiter, state, emitted } = setup({ tx: stepDown });
    limiter.currentScheduleLimitWatts();
    state.status = OCPPStatus.SuspendedEV;
    state.tx = null;
    limiter.currentScheduleLimitWatts();
    state.tx = stepDown;
    state.status = OCPPStatus.Charging;
    limiter.currentScheduleLimitWatts();
    expect(emitted).toHaveLength(2);
  });

  it("announces again after a new transaction re-arms it", () => {
    const { limiter, emitted } = setup({ tx: stepDown });
    limiter.currentScheduleLimitWatts();
    limiter.rearm();
    limiter.currentScheduleLimitWatts();
    expect(emitted).toHaveLength(2);
  });

  it("never emits from the pure resolve or from activePhaseCount", () => {
    const { limiter, emitted } = setup({ tx: stepDown });
    limiter.resolveScheduleConstraints(new Date(START.getTime() + 10_000));
    limiter.activePhaseCount();
    expect(emitted).toEqual([]);
  });
});

describe("ScheduleLimiter phases", () => {
  it("uses the connector's own wiring when no profile restricts it", () => {
    const { limiter } = setup();
    expect(limiter.activePhaseCount()).toBe(3);
  });

  it("narrows to a profile's numberPhases", () => {
    const { limiter } = setup({
      tx: profile([{ startPeriod: 0, limit: 7000, numberPhases: 1 }]),
    });
    expect(limiter.activePhaseCount()).toBe(1);
  });

  it("keeps a phase restriction in force even when the other profile wins on watts", () => {
    const tx = profile([{ startPeriod: 0, limit: 11000, numberPhases: 1 }]);
    const station = profile([{ startPeriod: 0, limit: 3000 }], {
      chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
      chargingProfileKind: ChargingProfileKindType.Absolute,
      startSchedule: "2026-01-01T00:00:00Z",
    } as Partial<ActiveChargingProfile>);
    const { limiter } = setup({ tx, station });
    expect(limiter.scheduleConstraints()).toEqual({
      watts: 3000,
      activePhases: 1,
    });
  });

  it("ignores a numberPhases of zero instead of dividing by it", () => {
    const { limiter } = setup({
      tx: profile([{ startPeriod: 0, limit: 7000, numberPhases: 0 }]),
    });
    expect(limiter.activePhaseCount()).toBe(3);
  });

  it("reads the cap and the phases from one instant", () => {
    const { limiter } = setup({
      tx: profile([
        { startPeriod: 0, limit: 7000, numberPhases: 3 },
        { startPeriod: 60, limit: 3000, numberPhases: 1 },
      ]),
    });
    const at = new Date(START.getTime() + 61_000);
    expect(limiter.resolveScheduleConstraints(at)).toEqual({
      watts: 3000,
      activePhases: 1,
    });
  });
});

describe("a station without any profile", () => {
  it("is uncapped, and a profile counts from the resolve after it came or went", () => {
    const store = new ChargingProfileStore();
    const at = new Date(START.getTime() + 10_000);
    const transaction = (): Transaction =>
      ({ startTime: START }) as unknown as Transaction;
    const profiles = new ConnectorChargingProfiles({
      connectorId: () => 1,
      nowDate: () => at,
      stationProfiles: () => store,
      transaction,
      emitChargingProfilesChange: () => {},
      emitChargingProfileChange: () => {},
    });
    const limiter = new ScheduleLimiter({
      nowDate: () => at,
      getActiveChargingProfile: (now) => profiles.getActiveChargingProfile(now),
      stationProfiles: () => store,
      evSettings: () =>
        ({
          currentType: "AC",
          phases: 3,
          voltageV: 230,
        }) as unknown as EVSettings,
      transaction,
      canPause: () => true,
      emitScheduleLimitChange: () => {},
    });
    const free = { scheduleLimitW: Infinity, activePhases: 3 };
    expect(limiter.scheduleTerm(at)).toEqual(free);

    const own = profile([{ startPeriod: 0, limit: 4000, numberPhases: 1 }]);
    const max = profile([{ startPeriod: 0, limit: 3000 }], {
      chargingProfileId: 2,
      connectorId: 0,
      chargingProfilePurpose: ChargingProfilePurposeType.ChargePointMaxProfile,
    });
    profiles.addChargingProfile(own);
    expect(limiter.scheduleTerm(at)).toEqual({
      scheduleLimitW: 4000,
      activePhases: 1,
    });
    store.add(max);
    expect(limiter.scheduleTerm(at)).toEqual({
      scheduleLimitW: 3000,
      activePhases: 1,
    });
    profiles.clearAllChargingProfiles();
    expect(limiter.scheduleTerm(at)).toEqual({
      scheduleLimitW: 3000,
      activePhases: 3,
    });
    store.take({ profileId: 2 });
    expect(store.isEmpty()).toBe(true);
    expect(limiter.scheduleTerm(at)).toEqual(free);
  });
});
