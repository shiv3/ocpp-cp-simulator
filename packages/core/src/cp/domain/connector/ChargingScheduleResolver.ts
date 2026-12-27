import type { ActiveChargingProfile } from "./Connector";
import {
  ChargingProfileKindType,
  ChargingRateUnitType,
  RecurrencyKindType,
} from "../types/OcppTypes";
import {
  type ElectricalSettings,
  isPhaseRestriction,
  powerWattsForCurrent,
} from "./ChargingCurve";

/**
 * Reference voltage used to convert ChargingRateUnit=A to watts when the
 * connector declares no electrical model of its own. OCPP 1.6 §7.5 does not
 * pin down a value (real CPs report the AC line voltage). 230 V matches IEC
 * single-phase; for 3-phase systems we multiply by numberPhases.
 *
 * A connector that *does* declare a model (`currentType` / `phases` /
 * `voltageV` / `powerFactor`, #301) converts through
 * {@link powerWattsForCurrent} instead, so the watt cap and the
 * `Current.Import` derived back from it agree. This constant remains the
 * fallback for the connectors that declare nothing, and it is still what
 * `GetCompositeSchedule` converts with when asked for the unit a profile
 * was not written in ({@link compositeLimitInUnit}).
 */
const REFERENCE_PHASE_VOLTAGE = 230;

/**
 * Result of resolving the currently effective limit for a connector.
 *
 * `watts` is the effective max power draw in W. `Infinity` means "no profile
 * active — uncapped" (auto-meter runs at its configured rate). `0` means
 * paused (SuspendedEVSE).
 */
export interface ResolvedScheduleLimit {
  watts: number;
  /** Source profile id, useful for logging / debugging. */
  profileId: number | null;
  /** Which schedule period (index) within the source profile is active. */
  periodIndex: number | null;
  /** Raw period limit value (in the profile's native unit). */
  rawLimit: number | null;
  /** Unit the profile declared (`W` or `A`). */
  unit: ChargingRateUnitType | null;
  /**
   * The active period's `numberPhases`, verbatim (`null` when the period
   * omits it or no profile is active). Carried out of the resolver so the
   * MeterValues side can narrow its per-phase sampling to the phases the
   * profile allows, using exactly the count that produced the watt cap
   * (#301).
   */
  limitNumberPhases: number | null;
}

const UNCAPPED: ResolvedScheduleLimit = {
  watts: Infinity,
  profileId: null,
  periodIndex: null,
  rawLimit: null,
  unit: null,
  limitNumberPhases: null,
};

const DAY_SEC = 24 * 3600;

function cycleSeconds(profile: ActiveChargingProfile): number {
  return profile.recurrencyKind === RecurrencyKindType.Weekly
    ? 7 * DAY_SEC
    : DAY_SEC;
}

/**
 * The instant an Absolute or Recurring schedule counts from: its
 * `startSchedule` (1.6 §7.13), else the profile's `validFrom`, else null
 * (the caller falls back to the transaction start). `startSchedule` is only
 * ever set by a request that sent it, so profiles without it keep the
 * `validFrom` / transaction-start anchor they always had.
 */
function scheduleAnchorMs(profile: ActiveChargingProfile): number | null {
  for (const iso of [profile.startSchedule, profile.validFrom]) {
    if (!iso) continue;
    const ms = new Date(iso).getTime();
    if (!Number.isNaN(ms)) return ms;
  }
  return null;
}

/**
 * Compute "seconds since the profile's reference point" given a profile and
 * the current transaction context, or `null` when the schedule is not in
 * effect at `now`. The reference depends on `chargingProfileKind`:
 *
 * - `Absolute`: elapsed from `startSchedule`, else `validFrom`. If neither is
 *   set we fall back to "seconds since transaction start" so the profile is
 *   still useful in a fresh session.
 * - `Recurring` (Daily/Weekly): wraps around the cycle starting at
 *   `startSchedule`, else `validFrom`, else the transaction start.
 * - `Relative`: elapsed from transaction start.
 *
 * Not in effect: before an explicit `startSchedule`, or once the schedule
 * `duration` has elapsed (per cycle for Recurring, where the duration and
 * the periods cannot run past the cycle: 1.6 errata 3.43, 3.44).
 */
function elapsedSecondsForProfile(
  profile: ActiveChargingProfile,
  transactionStart: Date | null,
  now: Date,
): number | null {
  const nowMs = now.getTime();
  const txMs = transactionStart?.getTime() ?? nowMs;
  const anchorMs = scheduleAnchorMs(profile);
  const started =
    profile.startSchedule &&
    profile.chargingProfileKind !== ChargingProfileKindType.Relative
      ? anchorMs !== null && anchorMs <= nowMs
      : true;
  if (!started) return null;

  let elapsed: number;
  let horizon = Infinity;
  switch (profile.chargingProfileKind) {
    case ChargingProfileKindType.Absolute:
      elapsed = Math.max(0, (nowMs - (anchorMs ?? txMs)) / 1000);
      break;
    case ChargingProfileKindType.Recurring: {
      const cycleSec = cycleSeconds(profile);
      elapsed = Math.max(0, (nowMs - (anchorMs ?? txMs)) / 1000) % cycleSec;
      horizon = cycleSec;
      break;
    }
    default:
      elapsed = Math.max(0, (nowMs - txMs) / 1000);
  }
  if (profile.duration !== undefined) {
    horizon = Math.min(horizon, profile.duration);
  }
  return elapsed < horizon ? elapsed : null;
}

/**
 * Whether the profile's schedule is running at `now`: it has reached its
 * `startSchedule` and its `duration` has not elapsed. Selection of the
 * highest stackLevel asks this first, so an ended profile yields to the next
 * lower one (1.6 errata 3.43). `transactionStart` is null outside a
 * transaction, where a profile anchored on it cannot have ended.
 */
export function isScheduleInEffect(
  profile: ActiveChargingProfile,
  transactionStart: Date | null,
  now: Date,
): boolean {
  if (transactionStart === null && scheduleAnchorMs(profile) === null) {
    return true;
  }
  return elapsedSecondsForProfile(profile, transactionStart, now) !== null;
}

/**
 * Pick the schedule period whose `startPeriod` is the latest one ≤ elapsed.
 * Periods are assumed sorted ascending; we sort defensively to handle CSMSs
 * that send them out of order.
 */
function selectPeriodIndex(
  profile: ActiveChargingProfile,
  elapsedSec: number,
): number | null {
  const periods = profile.chargingSchedulePeriods;
  if (periods.length === 0) return null;

  // A Recurring schedule does not execute periods past its cycle (errata 3.44).
  const cycleSec =
    profile.chargingProfileKind === ChargingProfileKindType.Recurring
      ? cycleSeconds(profile)
      : Infinity;
  const sorted = periods
    .map((p, idx) => ({ idx, startPeriod: p.startPeriod }))
    .filter((p) => p.startPeriod < cycleSec)
    .sort((a, b) => a.startPeriod - b.startPeriod);

  let selected: number | null = null;
  for (const entry of sorted) {
    if (entry.startPeriod <= elapsedSec) selected = entry.idx;
    else break;
  }
  // If elapsed is before the first period we treat the schedule as not yet in
  // effect (caller falls back to unlimited).
  return selected;
}

function limitToWatts(
  rawLimit: number,
  unit: ChargingRateUnitType,
  numberPhases: number | undefined,
  electrical: ElectricalSettings | undefined,
  jointPhases: number | null | undefined,
): number {
  // The phase count every applicable profile agrees on, when the caller knows
  // it. A profile's own `numberPhases` describes the phases *it* permits, but
  // delivery happens on the phases every profile permits, and an amp limit is
  // a per-phase current: converting 10 A on 3 phases while another profile
  // holds the connector to 1 gives a cap that draws about 13 A on the phase
  // actually in use, violating the 10 A limit still in force (#301).
  const phases =
    jointPhases ??
    (isPhaseRestriction(numberPhases) ? numberPhases : undefined);
  if (unit === ChargingRateUnitType.W) return rawLimit;
  // A → W through the connector's own model when it has one, so that the
  // W → A conversion `MeterValueBuilder` applies to the resulting cap lands
  // back on `rawLimit` rather than above it (#301).
  if (electrical) return powerWattsForCurrent(rawLimit, electrical, phases);
  // No model declared: the pre-#301 conversion. amperes × volts × phases,
  // with OCPP §7.21's default of 3 when no phase count is known at all.
  // Single-phase profiles must set numberPhases=1 explicitly. The joint count
  // applies here too — it can only ever narrow the cap, and leaving this
  // branch converting on phases another profile has excluded would keep the
  // violation alive for exactly the connectors with the least to say about
  // their own electrics.
  return rawLimit * REFERENCE_PHASE_VOLTAGE * (phases ?? 3);
}

/**
 * Resolve the effective wattage cap for a connector at this instant. Returns
 * `Infinity` when there's no active profile (i.e. the auto-meter is free to
 * use its scenario-configured rate).
 *
 * `electrical` is the connector's declared electrical model, when it has one.
 * It only affects a `ChargingRateUnit=A` profile, where it makes the A → W
 * conversion the exact inverse of the W → A one `MeterValueBuilder` uses to
 * report `Current.Import` (#301). Omit it — as `buildCompositeWattsSchedule`
 * does — for the pre-#301 conversion against a 230 V reference.
 */
export function resolveScheduleLimitWatts(
  profile: ActiveChargingProfile | null,
  transactionStart: Date | null,
  now: Date = new Date(),
  electrical?: ElectricalSettings,
  jointPhases?: number | null,
): ResolvedScheduleLimit {
  if (!profile || !transactionStart) return UNCAPPED;

  const elapsed = elapsedSecondsForProfile(profile, transactionStart, now);
  if (elapsed === null) return UNCAPPED;
  const idx = selectPeriodIndex(profile, elapsed);
  if (idx == null) return UNCAPPED;

  const period = profile.chargingSchedulePeriods[idx];
  const watts = limitToWatts(
    period.limit,
    profile.chargingRateUnit,
    period.numberPhases,
    electrical,
    jointPhases,
  );

  return {
    watts: Math.max(0, watts),
    profileId: profile.chargingProfileId,
    periodIndex: idx,
    rawLimit: period.limit,
    unit: profile.chargingRateUnit,
    limitNumberPhases: period.numberPhases ?? null,
  };
}

/**
 * §3.13.3 combined limit for a connector:
 *
 *   effective = min(connector's Tx-layer profile, ChargePointMaxProfile)
 *
 * Either side may be `null`; an absent profile contributes `Infinity` and
 * is therefore ignored by `min`. When both sides are absent the result is
 * `UNCAPPED`.
 *
 * The returned `profileId` / `periodIndex` come from whichever side is
 * tighter (so logs show which profile actually constrained the draw).
 *
 * Both sides are converted on the **joint** phase count
 * ({@link resolveEffectivePhaseLimit}) rather than on their own
 * `numberPhases`, because an ampere limit is a per-phase current and the
 * station delivers only on the phases every applicable profile permits.
 */
export function resolveEffectiveLimitWatts(
  txProfile: ActiveChargingProfile | null,
  chargePointMaxProfile: ActiveChargingProfile | null,
  transactionStart: Date | null,
  now: Date = new Date(),
  electrical?: ElectricalSettings,
): ResolvedScheduleLimit {
  // Phases first, then the conversion. The watt cap and the phase restriction
  // are independent constraints, but turning an ampere limit into watts
  // depends on both, so it cannot happen until both are known. Converting each
  // profile on its own `numberPhases` and only then taking the tighter wattage
  // let a 10 A / 3-phase TxProfile become 6900 W beside a 3000 W / 1-phase
  // ChargePointMaxProfile: 3000 W won, delivery was on the one phase the
  // station profile allowed, and that is roughly 13 A on it — over a 10 A
  // limit still in force (#301).
  const jointPhases = resolveEffectivePhaseLimit(
    txProfile,
    chargePointMaxProfile,
    transactionStart,
    now,
  );
  const tx = resolveScheduleLimitWatts(
    txProfile,
    transactionStart,
    now,
    electrical,
    jointPhases,
  );
  const cap = resolveScheduleLimitWatts(
    chargePointMaxProfile,
    transactionStart,
    now,
    electrical,
    jointPhases,
  );
  if (tx.watts === Infinity && cap.watts === Infinity) return UNCAPPED;
  // The tighter side wins. Equal watts → prefer the tx side (more
  // specific) for the metadata.
  if (cap.watts < tx.watts) return cap;
  return tx;
}

/**
 * The tightest `numberPhases` restriction in force across both applicable
 * profiles, or `null` when neither restricts the phase count.
 *
 * Resolved independently of {@link resolveEffectiveLimitWatts}, because the
 * watt cap and the phase restriction are independent constraints and the
 * profile that supplies one need not be the profile that supplies the other
 * (#301). Reading `limitNumberPhases` off the watt winner meant a Tx profile
 * restricting a connector to one phase was ignored whenever a three-phase
 * `ChargePointMaxProfile` happened to name the lower wattage — and the
 * MeterValues then claimed consumption on two phases the Tx profile had
 * excluded, while that restriction was still in force.
 */
export function resolveEffectivePhaseLimit(
  txProfile: ActiveChargingProfile | null,
  chargePointMaxProfile: ActiveChargingProfile | null,
  transactionStart: Date | null,
  now: Date = new Date(),
): number | null {
  const limits = [txProfile, chargePointMaxProfile]
    .map((p) => resolveScheduleLimitWatts(p, transactionStart, now))
    .map((r) => r.limitNumberPhases)
    // A `numberPhases` that is not a positive integer states no restriction we
    // can honour, so it must not narrow anything — least of all to zero (#301).
    .filter(isPhaseRestriction);
  return limits.length === 0 ? null : Math.min(...limits);
}

/**
 * The first instant after `now` (epoch ms) at which the clock alone can change
 * what `profiles` allow: a validity limit, a start, a period, an end or a new
 * cycle of any of them, whether or not it is the profile in force. An instant
 * too early costs a look at an unchanged limit, one too late would miss a
 * change, so every candidate counts.
 */
export function schedulesSteadyUntil(
  profiles: readonly ActiveChargingProfile[],
  transactionStart: Date | null,
  now: number,
): number {
  let until = Infinity;
  const at = (ms: number): void => {
    // Both sides of a boundary that is not a whole millisecond.
    for (const due of [Math.floor(ms), Math.ceil(ms) + 1]) {
      if (due > now && due < until) until = due;
    }
  };
  for (const profile of profiles) {
    for (const iso of [
      profile.validFrom,
      profile.validTo,
      profile.startSchedule,
    ]) {
      if (iso) at(new Date(iso).getTime());
    }
    const recurring =
      profile.chargingProfileKind === ChargingProfileKindType.Recurring;
    const cycleMs = recurring ? cycleSeconds(profile) * 1000 : 0;
    const offsets = profile.chargingSchedulePeriods.map((p) => p.startPeriod);
    if (profile.duration !== undefined) offsets.push(profile.duration);
    for (const start of [
      scheduleAnchorMs(profile),
      transactionStart?.getTime() ?? null,
    ]) {
      if (start === null) continue;
      const cycle = recurring
        ? start + Math.floor((now - start) / cycleMs) * cycleMs
        : start;
      at(cycle);
      if (recurring) at(cycle + cycleMs);
      for (const s of offsets) at(cycle + s * 1000);
    }
  }
  return until;
}

// ─── Composite schedule (GetCompositeSchedule.req) ───────────────────────

/**
 * The schedule period that set a composite slice's limit, as the CSMS sent
 * it. A composite restates the CSMS's own profiles, so the response is
 * built from this rather than from the watts (#323).
 */
export interface CompositeSource {
  limit: number;
  unit: ChargingRateUnitType;
  /**
   * The joint phase count in force ({@link resolveEffectivePhaseLimit}),
   * when any profile restricts it; for a single profile, its period's own
   * `numberPhases`.
   */
  numberPhases?: number;
}

export interface CompositePeriod {
  startPeriod: number;
  /** Watts. `Infinity` means "uncapped" — the caller should skip emitting
   *  a ChargingSchedulePeriod for this slice, since OCPP has no encoding
   *  for "no limit". */
  watts: number;
  /** The winning profile's period; absent when the slice is uncapped. */
  source?: CompositeSource;
}

/**
 * A composite slice's limit in the unit a GetCompositeSchedule.req asked
 * for, with the joint phase count as `numberPhases` (#323).
 *
 * - Same unit as the winning profile: its limit, verbatim — no A → W → A
 *   float drift. An ampere limit is per phase, so it holds on whatever
 *   phase count is in force.
 * - The other unit: converted on the 230 V reference and the joint phase
 *   count (3 when no profile restricts it), the same count `limitToWatts`
 *   used to compare it, so a W profile on 1 phase reads back as `W / 230`
 *   amperes, not `W / 690`.
 *
 *   A converted limit is floored to one decimal ({@link floorToTenth}):
 *   the 1.6 schema requires `limit` to be a multiple of 0.1, and a
 *   composite must not announce more than the profiles allow (#524).
 *
 * `numberPhases` is emitted only when a profile restricts the phase count;
 * none is invented.
 */
export function compositeLimitInUnit(
  period: CompositePeriod,
  unit: ChargingRateUnitType,
): { limit: number; numberPhases?: number } {
  const source = period.source;
  const phases = source?.numberPhases;
  const extra = phases === undefined ? {} : { numberPhases: phases };
  // Clamped like the watts, which never go below 0.
  if (source && source.unit === unit) {
    return { limit: Math.max(0, source.limit), ...extra };
  }
  // A finite slice always has a source (an uncapped one is skipped by the
  // callers), so reaching here with a W request means an A source: the
  // watts are a conversion too.
  if (unit === ChargingRateUnitType.W) {
    return { limit: floorToTenth(period.watts), ...extra };
  }
  return {
    limit: floorToTenth(period.watts / REFERENCE_PHASE_VOLTAGE / (phases ?? 3)),
    ...extra,
  };
}

/**
 * `value` rounded down to a multiple of 0.1, never below 0 (#524). The
 * 1e-9 absorbs float noise, so a value that is a multiple of 0.1 up to
 * binary representation (0.7, 6.1 × 230) is not pushed one step down; the
 * division by 10 returns the double nearest the decimal (7 / 10 is 0.7).
 * Non-finite values pass through.
 */
export function floorToTenth(value: number): number {
  if (!Number.isFinite(value)) return value;
  const scaled = value * 10;
  // Past ~1.8e307 the product overflows; such a double is already an integer.
  if (!Number.isFinite(scaled)) return Math.max(0, value);
  return Math.max(0, Math.floor(scaled + 1e-9) / 10);
}

function sameComposite(a: CompositePeriod, b: CompositePeriod): boolean {
  return (
    a.watts === b.watts &&
    a.source?.limit === b.source?.limit &&
    a.source?.unit === b.source?.unit &&
    a.source?.numberPhases === b.source?.numberPhases
  );
}

/**
 * The start a composite counts a Relative profile from: that of the
 * connector's own transaction (the start the enforced limit uses). For the
 * station level (no connector) the earliest start among the running
 * transactions: the station-wide profile has then been counted longest from
 * it, and one answer is wanted although the connectors' transactions differ in
 * age. `null` without a transaction.
 */
export function compositeTransactionStart(
  connectors: Iterable<{
    transaction: { startTime: Date; stopTime?: Date | null } | null;
  }>,
  runningOnly = false,
): Date | null {
  let earliest: Date | null = null;
  for (const { transaction } of connectors) {
    if (!transaction) continue;
    if (runningOnly && transaction.stopTime) continue;
    if (earliest === null || transaction.startTime < earliest) {
      earliest = transaction.startTime;
    }
  }
  return earliest;
}

export interface CompositeInput {
  /**
   * Tx-layer profile to apply across the duration. For a connector-scoped
   * composite this is `connector.getActiveChargingProfile()`. For
   * connectorId=0 composites the caller passes the SUM-of-connectors
   * pseudo-profile — currently we approximate that by passing the highest
   * connector Tx (simulator does not model multiple parallel sessions for
   * total-power purposes).
   */
  txProfile: ActiveChargingProfile | null;
  /** The station-wide ChargePointMaxProfile, if any. */
  chargePointMaxProfile: ActiveChargingProfile | null;
  /**
   * The start of the running transaction, when there is one: what a Relative
   * profile is counted from (1.6 §3.13.1, 2.0.1 K01), the same start the
   * enforced limit uses, so the composite equals the limit in force. Without
   * a transaction (`null`, absent) the composite anchor stands in for it.
   */
  transactionStart?: Date | null;
}

/**
 * Build a composite schedule over `[anchor, anchor + duration)`.
 *
 * Algorithm:
 *   1. Project each input profile onto absolute-time period boundaries
 *      inside the window. For Recurring profiles we expand cycles within
 *      `duration` (so a Daily profile contributes its 24-hour period set
 *      at every 24-hour offset that lands in the window).
 *   2. Walk the merged sorted boundary set. At each boundary compute the
 *      effective `min` across the inputs that are "live" at that instant.
 *   3. Collapse consecutive identical limits to keep the period count
 *      small (CSMSs commonly cap this around `ChargingScheduleMaxPeriods`).
 *
 * Output watts are clamped to `0..Infinity`. The CompositePeriod with
 * `watts === Infinity` is emitted; the SmartCharging handler decides
 * whether to skip those when serializing to ChargingSchedulePeriod[] (the
 * OCPP type has no "uncapped" encoding).
 *
 * Deliberately converts `ChargingRateUnit=A` against the 230 V reference
 * rather than the connector's electrical model: a composite is a
 * restatement of the CSMS's own profiles, not a metering claim. Every
 * profile converts on the joint phase count, as `resolveEffectiveLimitWatts`
 * does, so the winner and its watts are the cap metering applies at the
 * 230 V reference. Each slice carries the winning period as `source`, so the
 * response restates it in its own unit ({@link compositeLimitInUnit}); the
 * watts pick the winner and serve a request for the other unit (#323).
 * Consecutive slices merge only when they restate the same values.
 */
export function buildCompositeWattsSchedule(
  inputs: CompositeInput,
  anchor: Date,
  durationSeconds: number,
): CompositePeriod[] {
  const profiles: ActiveChargingProfile[] = [];
  if (inputs.txProfile) profiles.push(inputs.txProfile);
  if (inputs.chargePointMaxProfile) profiles.push(inputs.chargePointMaxProfile);
  if (profiles.length === 0) return [];

  // What the schedules are counted from: the transaction's start while one
  // runs, else the anchor (the answer without a transaction).
  const reference = inputs.transactionStart ?? anchor;

  // Collect boundary offsets (seconds since anchor) where the effective
  // limit could change. We seed with 0 to ensure at least one slice; the
  // window-end at `duration` bounds the last slice but is not emitted.
  const boundaries = new Set<number>([0]);
  for (const profile of profiles) {
    addProfileBoundaries(
      profile,
      anchor,
      reference,
      durationSeconds,
      boundaries,
    );
  }
  // `startPeriod` is an integer (1.6 §7.15, 2.0.1 ChargingSchedulePeriodType):
  // a window anchored between whole seconds of a schedule rounds each
  // boundary up to the first whole second at which the new limit holds. The
  // offsets are first cut to millisecond precision, so float noise on an
  // exact second does not push it one second later.
  const sorted = Array.from(
    new Set(Array.from(boundaries, (s) => Math.ceil(Number(s.toFixed(3))))),
  )
    .filter((s) => s >= 0 && s < durationSeconds)
    .sort((a, b) => a - b);

  // Compute effective limit at each boundary.
  const slices: CompositePeriod[] = [];
  for (const startPeriod of sorted) {
    const at = new Date(anchor.getTime() + startPeriod * 1000);
    let slice: CompositePeriod = { startPeriod, watts: Infinity };
    // Every profile converts on the joint phase count, exactly as metering
    // does (`resolveEffectiveLimitWatts`): an ampere limit is per phase and
    // delivery happens only on the phases every profile permits, so the
    // composite restates the cap that is actually applied (#323).
    const jointPhases = resolveEffectivePhaseLimit(
      inputs.txProfile,
      inputs.chargePointMaxProfile,
      reference,
      at,
    );
    const numberPhases =
      jointPhases === null ? {} : { numberPhases: jointPhases };
    for (const profile of profiles) {
      // For Recurring/Absolute kinds the resolver walks elapsed time from
      // the profile's reference; for Relative it's elapsed from the start of
      // the transaction (the anchor when none runs). The tx side wins a tie.
      const r = resolveScheduleLimitWatts(
        profile,
        reference,
        at,
        undefined,
        jointPhases,
      );
      if (r.watts < slice.watts && r.rawLimit !== null && r.unit !== null) {
        slice = {
          startPeriod,
          watts: r.watts,
          source: { limit: r.rawLimit, unit: r.unit, ...numberPhases },
        };
      }
    }
    const last = slices[slices.length - 1];
    if (!last || !sameComposite(last, slice)) slices.push(slice);
  }
  return slices;
}

/**
 * Push boundary offsets (relative to `anchor`, in seconds) where the given
 * profile's period selection could change inside `[0, duration)`.
 *
 * - `Absolute` / `Relative`: each `startPeriod` (validated against the
 *   profile's reference instant) translates to an offset from `anchor`.
 * - `Recurring`: we expand the period set across every cycle that
 *   intersects the window.
 *
 * Defensive: profiles with no periods, periods past `duration`, or with
 * insane start offsets are silently dropped here — the resolver still
 * treats them as uncapped on lookup.
 */
function addProfileBoundaries(
  profile: ActiveChargingProfile,
  anchor: Date,
  reference: Date,
  durationSeconds: number,
  out: Set<number>,
): void {
  const periods = profile.chargingSchedulePeriods;
  if (periods.length === 0) return;
  const sorted = [...periods].sort((a, b) => a.startPeriod - b.startPeriod);

  // Profile reference instant in ms — see elapsedSecondsForProfile.
  const refMs = profileReferenceMs(profile, reference);
  const anchorMs = anchor.getTime();

  const endOffset = (startMs: number, horizonSec: number) =>
    (startMs - anchorMs) / 1000 +
    Math.min(horizonSec, profile.duration ?? Infinity);

  if (profile.chargingProfileKind === ChargingProfileKindType.Recurring) {
    const cycleSec = cycleSeconds(profile);
    // First cycle that touches [anchorMs, anchorMs + durationSeconds): the
    // one containing the anchor, or the schedule's first when it starts later.
    let cycleStartMs = refMs;
    if (refMs <= anchorMs) {
      const cyclesElapsed = Math.floor((anchorMs - refMs) / 1000 / cycleSec);
      cycleStartMs = refMs + cyclesElapsed * cycleSec * 1000;
    }
    while (cycleStartMs < anchorMs + durationSeconds * 1000) {
      for (const p of sorted) {
        if (p.startPeriod >= cycleSec) continue;
        const offset = (cycleStartMs - anchorMs) / 1000 + p.startPeriod;
        if (offset >= 0 && offset < durationSeconds) out.add(offset);
      }
      // The instant the cycle's schedule ends (its duration, at most the cycle).
      const end = endOffset(cycleStartMs, cycleSec);
      if (end >= 0 && end < durationSeconds) out.add(end);
      cycleStartMs += cycleSec * 1000;
    }
    return;
  }

  // Absolute / Relative: each startPeriod is an offset from `refMs`.
  for (const p of sorted) {
    const offset = (refMs - anchorMs) / 1000 + p.startPeriod;
    if (offset >= 0 && offset < durationSeconds) out.add(offset);
  }
  if (profile.duration !== undefined) {
    const end = endOffset(refMs, Infinity);
    if (end >= 0 && end < durationSeconds) out.add(end);
  }
}

function profileReferenceMs(
  profile: ActiveChargingProfile,
  reference: Date,
): number {
  switch (profile.chargingProfileKind) {
    case ChargingProfileKindType.Relative:
      return reference.getTime();
    case ChargingProfileKindType.Absolute:
    case ChargingProfileKindType.Recurring: {
      return scheduleAnchorMs(profile) ?? reference.getTime();
    }
    default:
      return reference.getTime();
  }
}
