import {
  currentAmpsFor,
  effectiveChargingPowerW,
  effectivePowerFactor,
  effectiveVoltageV,
  resolveSocForCurve,
} from "./ChargingCurve";
import type { EVSettings } from "./EVSettings";
import { externalCapWOf, type ExternalTerm } from "./ExternalLimit";
import {
  rampFactor,
  secondBucket,
  seededUnit,
  type MeterRealism,
} from "./MeterRealism";
import {
  vehicleBidirectionalOf,
  type ResolvedV2x,
  type V2xOperationMode,
} from "../v2x/V2xSchedule";

/**
 * The physical state of one connector at one instant, resolved once.
 *
 * Protocol-agnostic on purpose: this module imports nothing from
 * `cp/infrastructure/transport/` or `ocpp/`. MeterValues, the energy register
 * and `Power.Offered` all read the same record and only format it, so a
 * quantity cannot be derived differently by the path that accumulates and the
 * path that reports (#327). "Every sample in one MeterValue describes one
 * instant" is structural here: every field below comes from the same inputs.
 */
export interface OperatingPoint {
  /** Epoch ms the schedule was resolved at. */
  at: number;
  /** Active charging-profile cap in watts, `Infinity` when uncapped. */
  scheduleLimitW: number;
  /** The charger's delivery cap for this connector in watts (hardware, not
   *  the CSMS), `Infinity` when none is declared (#327). */
  chargerCapW: number;
  /** The external cap (#931) in watts on the vehicle side, `Infinity` when
   *  no external limit is active. Grid-side limits are already multiplied by
   *  {@link conversionEfficiency}. */
  externalCapW: number;
  /** The tightest limit the report is bounded by: the schedule limit, the
   *  charger cap and the external cap, `Infinity` when none exists. Samples
   *  round against this, never past it. */
  boundW: number;
  /** Phases in use: the wiring (1 for DC) narrowed by the profile. */
  activePhases: number;
  /** What the battery accepts now, curve included; 0 unless `Charging`. */
  acceptedW: number;
  /** What the EVSE offers now, curve excluded; 0 unless the EVSE is
   *  energized: a running transaction in `Charging` or `SuspendedEV`
   *  (see {@link FaultTerm.offering}). */
  offeredW: number;
  /** Line current for {@link acceptedW}, over {@link activePhases}. */
  currentA: number;
  /** Line current for {@link offeredW}, over {@link activePhases}. */
  offeredCurrentA: number;
  /** {@link boundW} in amperes, `Infinity` when unbounded. */
  limitA: number;
  /** The voltage that produced the currents, not the raw configured value. */
  voltageV: number;
  /** The cos φ that produced the currents, not the raw configured value. */
  powerFactor: number;
  /** State of charge in percent, `null` before the first synced tick. */
  soc: number | null;
  /**
   * The ceiling the energy register accumulates against. Differs from
   * {@link acceptedW} in two deliberate ways: it is not gated on `Charging`
   * (the scheduler ticks through pauses), and with no curve it is exactly the
   * schedule limit (`Infinity` when uncapped), so a curve-less scenario keeps
   * its own increment trajectory. 0 while the energy offer is suspended.
   *
   * Upper bound on this tick's register delta, not a cap on acceptance. Pinned
   * by `OperatingPoint.agreement.test.ts`:
   *
   * - charging with a curve (and a finite vehicle ceiling):
   *   `accumulationCapW === acceptedW`;
   * - no curve: `accumulationCapW === boundW`, the schedule limit narrowed by
   *   the charger cap, so the register and `Power.Active.Import` cannot
   *   disagree about it;
   * - energy offer suspended: `0`;
   * - any other status: same as the charging case. Whether the register ticks
   *   at all is the scheduler's decision, not the point's.
   */
  accumulationCapW: number;
  /**
   * What binds the offer, for diagnostics (`ConnectorSnapshot.power`); never
   * on the wire. `"suspended"` while the energy offer is withheld,
   * `"schedule"` when the profile cap is below what the vehicle would take,
   * `"vehicle"` when the vehicle's ceiling or curve is the tightest known
   * term, `"charger"` when the charger cap is below the schedule limit and
   * the vehicle's ceiling, `"external"` when an external limit (#931) is
   * below all of those, `"none"` when nothing is known to bind.
   */
  limitedBy: OperatingPointLimit;
  /**
   * Multiplier the opt-in meter realism applied to the accepted power
   * (power ramp-up × seeded power fluctuation, #614); exactly 1 when neither
   * is configured. The register tick scales a configured increment by it, so
   * the energy it adds is the integral of the power that is reported.
   */
  deliveryFactor: number;
  /** What the vehicle asks for in watts (its behavior, #835); `Infinity` when
   *  it asks for no less than it can take. A term of the acceptance next to
   *  the vehicle ceiling and the curve, never of the offer: it cannot raise
   *  what the CSMS or the charger allow. */
  demandW: number;
  /** Fraction of the AC input that reaches the vehicle (#608); 1 unless a DC
   *  conversion efficiency is configured for a DC connector. */
  conversionEfficiency: number;
  /** AC input power for {@link acceptedW}: `acceptedW / conversionEfficiency`
   *  (#608). What a grid-side meter sees; the connector's own samples keep
   *  reporting the vehicle side. */
  inputW: number;
  /** Power the connector exports (V2X, #615) in watts; 0 unless a discharge
   *  term is configured and the connector is `Charging`. */
  exportW: number;
  /** Line current for {@link exportW}. */
  exportCurrentA: number;
  /** The V2X setpoint in force in watts (2.1 block Q, #1159): negative for
   *  discharging. `null` without a V2X schedule period or in a mode without
   *  a setpoint. */
  setpointW: number | null;
  /** The operation mode of the active V2X period, `null` without one. */
  operationMode: V2xOperationMode | null;
  /** What the active V2X period asks the vehicle to give back, in watts,
   *  whatever the status and the SoC; 0 unless the connector and the vehicle
   *  are both bidirectional. Above 0, a zero import cap is not a pause. */
  dischargeRequestW: number;
  /** Independent per-phase quantities (#615); `null` unless configured and
   *  all three phases are in use. */
  phaseDetail: PhaseDetail | null;
}

/** Per-phase quantities of a 3-phase connector, resolved with the point. */
export interface PhaseDetail {
  /** L1-N, L2-N, L3-N volts. */
  voltageV: [number, number, number];
  /** L1-L2, L2-L3, L3-L1 volts. */
  lineToLineV: [number, number, number];
  /** Current of each phase for its share of {@link OperatingPoint.acceptedW}. */
  currentA: [number, number, number];
  /** Active power of each phase; adds up to `acceptedW`. */
  powerW: [number, number, number];
  /** Whether the line-to-line voltages are reported. */
  lineToLine: boolean;
}

/** The opt-in meter realism of one resolve (#614, #615). */
export interface MeterTerm {
  /** `undefined`: the historical, constant output. */
  realism?: MeterRealism;
  /** Epoch ms the running transaction started, for the ramp-up; `undefined`
   *  outside a transaction (no ramp). */
  sessionStartedAt?: number;
}

export type OperatingPointLimit =
  "schedule" | "charger" | "vehicle" | "external" | "suspended" | "none";

/** The CSMS allocation, resolved from one instant. */
export interface ScheduleTerm {
  /** Active charging-profile cap in watts, `Infinity` when uncapped. */
  scheduleLimitW: number;
  /** Wiring narrowed by the profile's `numberPhases`; never 0. */
  activePhases: number;
  /** The V2X side of the active period (#1159); absent on a classic one. */
  v2x?: ResolvedV2x;
}

/**
 * The car side, resolved. Built by {@link vehicleTermOf} from the connector's
 * resolved EV settings (never from a profile store or catalogue: the
 * offline guarantee of #458), so the resolver sees one ceiling and one curve.
 */
export interface VehicleTerm {
  /** The vehicle's own ceiling in watts, `Infinity` when unconfigured. */
  maxW: number;
  /** Battery-acceptance curve; `undefined` or empty for flat acceptance. */
  curve: EVSettings["chargingCurve"];
  /** Voltage, phases, current type and cos φ the currents are derived with;
   *  `{}` for a connector that declares no electrical model. */
  electrical: Partial<EVSettings>;
  /** The vehicle's discharge side (#1159): its ceiling in watts and the SoC
   *  at or under which it stops. Absent for a vehicle that only charges. */
  discharge?: { maxW: number; minSocPercent: number };
}

/** The session the vehicle is charging for (see {@link SessionIntent}). */
export interface SessionTerm {
  /** Opening SoC of this session when known; seeds the curve before the
   *  first synced tick. */
  initialSoc: number | undefined;
}

/**
 * The charger side: what the hardware can deliver on this connector (#327).
 * Immutable at run time (blueprint, `cp.create`); `Infinity` when unknown.
 */
export interface ChargerTerm {
  /** Delivery cap in watts, `Infinity` when none is declared. */
  maxDeliveryW: number;
  /**
   * This connector's share of the station's power budget in watts (#608),
   * `Infinity` or absent when the station does not share power. The station
   * term of the resolution: the cap that applies is the lower of this and
   * {@link maxDeliveryW}.
   */
  stationShareW?: number;
  /** DC conversion efficiency in (0, 1] (#608), absent or 1 for none. Applied
   *  only to a DC vehicle. */
  conversionEfficiency?: number;
}

/** What the vehicle asks for now (see `@ocpp-cp-simulator/vehicle`). */
export interface DemandTerm {
  /** Requested power in watts; 0 while the vehicle is not ready. */
  requestedW: number;
}

/** The efficiency that applies: only a DC vehicle on a charger with a
 *  configured efficiency below 1 loses anything in conversion (#608). */
export function conversionEfficiencyOf(
  currentType: EVSettings["currentType"],
  efficiency: number | undefined,
): number {
  return currentType === "DC" &&
    efficiency !== undefined &&
    efficiency > 0 &&
    efficiency < 1
    ? efficiency
    : 1;
}

/** The charger term for a declared cap in watts (`undefined`: none). */
export function chargerTermOf(
  maxDeliveryPowerW: number | undefined,
  station: Pick<ChargerTerm, "stationShareW" | "conversionEfficiency"> = {},
): ChargerTerm {
  return {
    ...station,
    maxDeliveryW:
      maxDeliveryPowerW !== undefined &&
      Number.isFinite(maxDeliveryPowerW) &&
      maxDeliveryPowerW > 0
        ? maxDeliveryPowerW
        : Infinity,
  };
}

/** What can pause or zero the offer. */
export interface FaultTerm {
  /**
   * The EVSE is energizing the connector: a running transaction in `Charging`
   * or `SuspendedEV`. `SuspendedEVSE` (the EVSE withholds energy) and every
   * state before or after the session offer nothing. In `SuspendedEV` the EVSE
   * still offers energy and the vehicle takes none (OCPP 1.6 §7.7, 2.0.1
   * ChargingStateEnumType), which is why `Power.Offered` (1.6 §7.31, 2.0.1
   * §3.50) reads the offer there and `Power.Active.Import` reads 0.
   */
  offering: boolean;
  /** `SuspendedEV`: the register ticks but the offer is withheld. */
  energyOfferSuspended: boolean;
  /** The id of the running transaction was not accepted and the
   *  `MaxEnergyOnInvalidId` allowance is used up (E05.FR.02): the register
   *  stops rising, the offer itself is unchanged. */
  energyHeld?: boolean;
}

/** The input terms of one resolve (#327). Required and non-nullable on
 *  purpose: a caller cannot hand the resolver a half-built vehicle. */
export interface OperatingPointInputs {
  /** Epoch ms the schedule was resolved at (the connector's `SimClock`). */
  at: number;
  /** `Charging` right now; the only status that accepts power. */
  charging: boolean;
  /** Connector SoC in percent, `null` before the first synced tick. */
  soc: number | null;
  schedule: ScheduleTerm;
  vehicle: VehicleTerm;
  session: SessionTerm;
  charger: ChargerTerm;
  fault: FaultTerm;
  /** `{}` for a connector without meter realism. */
  meter: MeterTerm;
  /** The vehicle's demand (#835); absent for a vehicle without a behavior,
   *  which asks for all it can take. */
  demand?: DemandTerm;
  /** External electrical limits (#931), leases already applied; absent or
   *  empty for none, which leaves every output as it was without the term. */
  external?: ExternalTerm;
}

/** The vehicle term for the connector's resolved EV settings (`undefined`:
 *  none yet, i.e. unknown ceiling and no electrical model). */
export function vehicleTermOf(settings: EVSettings | undefined): VehicleTerm {
  const maxKw = settings?.maxChargingPowerKw ?? 0;
  const discharge = vehicleBidirectionalOf(settings);
  return {
    maxW: maxKw > 0 ? maxKw * 1000 : Infinity,
    curve: settings?.chargingCurve,
    electrical: settings ?? {},
    ...(discharge && { discharge }),
  };
}

/**
 * What bounds and shapes the delivery at one instant, apart from the two
 * quantities that move with the energy itself: the state of charge and what
 * the vehicle asks for. {@link resolveOperatingPoint} and the replay of a
 * charging session (`DeliveryPlan.ts`) read the power from here and from
 * {@link acceptedPowerW}, so the register cannot follow another formula than
 * the samples.
 */
export interface DeliveryTerms {
  readonly chargerCapW: number;
  readonly externalCapW: number;
  readonly boundW: number;
  /** {@link boundW} as the wire can carry it at the voltage of the instant. */
  readonly lineBoundW: number;
  readonly sagFactor: number;
  readonly evMaxW: number;
  readonly curve: EVSettings["chargingCurve"];
  readonly conversionEfficiency: number;
  readonly deliveryFactor: number;
  /** The voltage of the instant in the vehicle's electrical model. */
  readonly electrical: Partial<EVSettings>;
  readonly phaseVoltages: [number, number, number] | null;
}

/** The terms of `inputs` at its instant; reads neither the SoC nor the
 *  demand. */
export function deliveryTermsOf(
  inputs: Omit<OperatingPointInputs, "soc" | "demand">,
): DeliveryTerms {
  const { at, schedule, vehicle, charger, meter } = inputs;
  const { scheduleLimitW, activePhases } = schedule;
  // The hardware's cap on this connector and its share of the station's
  // budget (#608) are one cap: the lower of the two.
  const chargerCapW = Math.min(
    charger.maxDeliveryW,
    charger.stationShareW ?? Infinity,
  );
  const conversionEfficiency = conversionEfficiencyOf(
    vehicle.electrical.currentType,
    charger.conversionEfficiency,
  );
  // An outside controller's cap (#931), on the vehicle side.
  const externalCapW = externalCapWOf(
    inputs.external,
    vehicle.electrical,
    activePhases,
    conversionEfficiency,
  );
  // The one narrowing of the CSMS allocation by the hardware and by an
  // external limit: every term below (acceptance, offer, register bound,
  // report bound) reads it, so a cap cannot bind one and not another.
  const boundW = Math.min(scheduleLimitW, chargerCapW, externalCapW);
  const realism = meter.realism;
  // The voltage that produces every current: fluctuated once here, so the
  // sample set and the register read the same value (#614).
  const voltageFactor = drawOf(
    realism,
    at,
    1,
    realism?.fluctuation?.voltagePct,
  );
  const electrical: Partial<EVSettings> =
    voltageFactor === 1
      ? vehicle.electrical
      : {
          ...vehicle.electrical,
          voltageV: effectiveVoltageV(vehicle.electrical) * voltageFactor,
        };
  // Per-phase voltages of a 3-phase connector with phase detail (#615).
  const phaseVoltages = phaseVoltagesOf(
    realism,
    electrical,
    activePhases,
    realism?.seed ?? 0,
    secondBucket(at),
  );
  // The bound is resolved at the nominal voltage, and the line current it
  // allows (the amperes of an A-unit profile, #846) is what the wire is
  // limited to: a sagging voltage carries less power through those amperes,
  // never more current. A raised voltage leaves the bound in watts as is.
  const nominalV = effectiveVoltageV(vehicle.electrical);
  const sagFactor = Math.min(
    1,
    (phaseVoltages
      ? (phaseVoltages[0] + phaseVoltages[1] + phaseVoltages[2]) / 3
      : effectiveVoltageV(electrical)) / nominalV,
  );
  const ramp =
    realism?.rampUp && meter.sessionStartedAt !== undefined
      ? rampFactor(realism.rampUp, at - meter.sessionStartedAt)
      : 1;
  return {
    chargerCapW,
    externalCapW,
    boundW,
    lineBoundW: sagFactor < 1 ? boundW * sagFactor : boundW,
    sagFactor,
    evMaxW: vehicle.maxW,
    curve: vehicle.curve,
    conversionEfficiency,
    deliveryFactor:
      ramp * drawOf(realism, at, 2, realism?.fluctuation?.powerPct),
    electrical,
    phaseVoltages,
  };
}

/** The seeded draw of `channel` for the second of `at`: 1 ± `halfWidthPct`
 *  percent (#614). */
function drawOf(
  realism: MeterRealism | undefined,
  at: number,
  channel: number,
  halfWidthPct: number | undefined,
): number {
  return halfWidthPct
    ? 1 +
        (halfWidthPct / 100) *
          seededUnit(realism?.seed ?? 0, secondBucket(at), channel)
    : 1;
}

// The vehicle's demand caps what the battery takes. It is applied after
// the curve, not in place of the ceiling: the curve is a fraction of the
// ceiling, and a reduced demand is not a smaller battery (#835). With
// nothing else known the resolver reports 0, which must not hide a finite
// demand.
function withDemand(
  watts: number,
  demandW: number,
  nothingKnown: boolean,
): number {
  return demandW === Infinity
    ? watts
    : nothingKnown
      ? demandW
      : Math.min(watts, demandW);
}

/** The most {@link acceptedPowerW} can return for `terms` and `demandW`,
 *  whatever the SoC; `Infinity` when nothing bounds it. */
export function powerCeilingW(terms: DeliveryTerms, demandW: number): number {
  return Math.min(terms.lineBoundW, terms.evMaxW, demandW);
}

/** What a charging battery at `curveSoc` takes when it asks for `demandW`. */
export function acceptedPowerW(
  terms: DeliveryTerms,
  curveSoc: number,
  demandW: number,
): number {
  const { evMaxW, boundW, lineBoundW, deliveryFactor } = terms;
  const baseAcceptedW = withDemand(
    effectiveChargingPowerW({
      evMaxW,
      curve: terms.curve,
      socPercent: curveSoc,
      scheduleLimitWatts: boundW,
    }),
    demandW,
    !Number.isFinite(evMaxW) && !Number.isFinite(boundW),
  );
  // Ramp and fluctuation never carry the report past the bound (the CSMS
  // allocation narrowed by the hardware) or the vehicle's own ceiling, so a
  // fluctuating load at full power dips below it and never rises above.
  return deliveryFactor === 1
    ? Math.min(baseAcceptedW, lineBoundW)
    : Math.min(baseAcceptedW * deliveryFactor, powerCeilingW(terms, demandW));
}

/** Resolve every physical quantity for one instant from already-resolved
 *  input terms. Pure: no clock, no connector, no store. */
export function resolveOperatingPoint(
  inputs: OperatingPointInputs,
): OperatingPoint {
  const { at, schedule, vehicle, session, fault, meter } = inputs;
  const { scheduleLimitW, activePhases } = schedule;
  const terms = deliveryTermsOf(inputs);
  const { chargerCapW, externalCapW, boundW, lineBoundW, sagFactor } = terms;
  const { conversionEfficiency, deliveryFactor, electrical, phaseVoltages } =
    terms;
  const demandW = inputs.demand?.requestedW ?? Infinity;
  const { maxW: evMaxW, curve } = vehicle;
  const realism = meter.realism;
  const seed = realism?.seed ?? 0;
  const bucket = secondBucket(at);
  const limitA = currentAmpsFor(boundW, vehicle.electrical, activePhases);
  // A discharge setpoint (2.1 block Q, #1159) moves power only when the
  // hardware and the vehicle are both bidirectional, and the vehicle only
  // above its SoC floor. The import side needs no gate here: the period's
  // import cap is already zero (`importLimitOf`).
  const exportW = exportPowerW(inputs, terms);
  const exporting = exportW > 0;
  const curveSoc = resolveSocForCurve(
    inputs.soc,
    session.initialSoc,
    undefined,
  );
  const acceptedW =
    inputs.charging && !exporting
      ? acceptedPowerW(terms, curveSoc, demandW)
      : 0;
  // The curve describes battery acceptance, not EVSE capability: a 100 kW
  // charger still offers 100 kW to a nearly full battery (#301).
  const offeredW = fault.offering
    ? effectiveChargingPowerW({
        evMaxW,
        curve: undefined,
        socPercent: null,
        scheduleLimitWatts: lineBoundW,
      })
    : 0;

  let accumulationCapW: number;
  if (fault.energyOfferSuspended || fault.energyHeld || exporting) {
    accumulationCapW = 0;
  } else if (!curve || curve.length === 0 || !Number.isFinite(evMaxW)) {
    accumulationCapW = boundW;
  } else {
    accumulationCapW = effectiveChargingPowerW({
      evMaxW,
      curve,
      socPercent: curveSoc,
      scheduleLimitWatts: boundW,
    });
  }
  if (accumulationCapW > 0 && demandW !== Infinity) {
    accumulationCapW = Math.min(accumulationCapW, demandW);
  }
  if (deliveryFactor !== 1 && Number.isFinite(accumulationCapW)) {
    accumulationCapW = Math.min(
      accumulationCapW * deliveryFactor,
      powerCeilingW(terms, demandW),
    );
  } else if (sagFactor < 1) {
    accumulationCapW = Math.min(accumulationCapW, lineBoundW);
  }

  // Jitter of the current as a meter reads it, on top of the load (#614).
  const currentFactor = drawOf(
    realism,
    at,
    3,
    realism?.fluctuation?.currentPct,
  );

  return {
    at,
    scheduleLimitW,
    chargerCapW,
    externalCapW,
    boundW,
    activePhases,
    acceptedW,
    offeredW,
    // The meter's jitter reads the load, it does not carry it past the limit.
    currentA: Math.min(
      currentAmpsFor(acceptedW, electrical, activePhases) * currentFactor,
      limitA,
    ),
    offeredCurrentA: currentAmpsFor(offeredW, electrical, activePhases),
    limitA,
    voltageV: effectiveVoltageV(electrical),
    powerFactor: effectivePowerFactor(electrical),
    soc: inputs.soc,
    deliveryFactor,
    demandW,
    conversionEfficiency,
    inputW: acceptedW / conversionEfficiency,
    exportW,
    exportCurrentA: currentAmpsFor(exportW, electrical, activePhases),
    setpointW: schedule.v2x?.setpointW ?? null,
    operationMode: schedule.v2x?.operationMode ?? null,
    dischargeRequestW: dischargeRequestWOf(inputs),
    phaseDetail: phaseDetailOf(
      realism,
      electrical,
      phaseVoltages,
      acceptedW,
      limitA,
      seed,
      bucket,
    ),
    accumulationCapW,
    limitedBy: limitedByOf(
      fault.energyOfferSuspended,
      scheduleLimitW,
      chargerCapW,
      externalCapW,
      withDemand(
        effectiveChargingPowerW({
          evMaxW,
          curve,
          socPercent: curveSoc,
          scheduleLimitWatts: Infinity,
        }),
        demandW,
        !Number.isFinite(evMaxW),
      ),
      Math.min(evMaxW, demandW),
    ),
  };
}

/** The power the connector gives back in watts (V2X): the forced export of the
 *  meter, else what a discharge setpoint takes out of the vehicle. */
export function exportPowerW(
  inputs: Omit<OperatingPointInputs, "demand">,
  terms: Pick<DeliveryTerms, "chargerCapW" | "evMaxW">,
): number {
  if (!inputs.charging) return 0;
  const forcedW = inputs.meter.realism?.export?.powerW ?? 0;
  return forcedW > 0
    ? Math.min(forcedW, terms.chargerCapW, terms.evMaxW)
    : setpointExportWOf(inputs);
}

/**
 * The power a discharge setpoint takes out of the vehicle now, in watts: the
 * schedule's request, capped by the EVSE's and the vehicle's discharge
 * ceilings; 0 unless both are bidirectional, and 0 once the vehicle is at or
 * under its SoC floor. An unknown SoC does not hold the discharge back.
 */
function setpointExportWOf(
  inputs: Omit<OperatingPointInputs, "demand">,
): number {
  const requestW = dischargeRequestWOf(inputs);
  const hardware = inputs.meter.realism?.bidirectional;
  const vehicle = inputs.vehicle.discharge;
  if (requestW <= 0 || !hardware || !vehicle) return 0;
  const soc = inputs.soc ?? inputs.session.initialSoc ?? null;
  if (soc !== null && soc <= vehicle.minSocPercent) return 0;
  return Math.min(requestW, hardware.maxDischargePowerW, vehicle.maxW);
}

/** The schedule's discharge request, 0 unless both sides can discharge. */
function dischargeRequestWOf(
  inputs: Omit<OperatingPointInputs, "soc" | "demand">,
): number {
  return inputs.meter.realism?.bidirectional && inputs.vehicle.discharge
    ? (inputs.schedule.v2x?.dischargeRequestW ?? 0)
    : 0;
}

/** What binds the offer, for diagnostics. Evaluated whatever the status, as
 *  "what would bind if it were charging". `vehicleW` is 0 when the vehicle's
 *  ceiling is unknown, which counts as no vehicle limit. */
function limitedByOf(
  suspended: boolean,
  scheduleLimitW: number,
  chargerCapW: number,
  externalCapW: number,
  vehicleW: number,
  evMaxW: number,
): OperatingPointLimit {
  if (suspended) return "suspended";
  const internalCapW = Math.min(scheduleLimitW, chargerCapW);
  const capW = Math.min(internalCapW, externalCapW);
  // Equal limits are attributed to the CSMS allocation, then to the
  // hardware: an external limit is named only when it is strictly tighter,
  // so a station without one reads exactly as before (#931).
  const capBy: OperatingPointLimit =
    externalCapW < internalCapW
      ? "external"
      : chargerCapW < scheduleLimitW
        ? "charger"
        : "schedule";
  if (Number.isFinite(evMaxW)) return capW < vehicleW ? capBy : "vehicle";
  return Number.isFinite(capW) ? capBy : "none";
}

/** The phase swing of channel `channel`: 1 ± `halfWidthPct` percent. */
function phaseSwing(
  seed: number,
  bucket: number,
  channel: number,
  halfWidthPct: number | undefined,
): number {
  return 1 + ((halfWidthPct ?? 0) / 100) * seededUnit(seed, bucket, channel);
}

/** The L1-N, L2-N, L3-N volts when per-phase detail applies (#615), or
 *  `null` when not configured or not all three phases are in use (the same
 *  rule as the per-phase samples: a subset of L1/L2/L3 would invent an
 *  allocation). */
function phaseVoltagesOf(
  realism: MeterRealism | undefined,
  electrical: Partial<EVSettings>,
  activePhases: number,
  seed: number,
  bucket: number,
): [number, number, number] | null {
  const config = realism?.phases;
  if (!config || activePhases !== 3 || electrical.currentType === "DC") {
    return null;
  }
  const nominalV = effectiveVoltageV(electrical);
  const pct = config.voltageImbalancePct;
  return [
    nominalV * phaseSwing(seed, bucket, 11, pct),
    nominalV * phaseSwing(seed, bucket, 12, pct),
    nominalV * phaseSwing(seed, bucket, 13, pct),
  ];
}

/** The independent per-phase quantities (#615), or `null` without
 *  {@link phaseVoltagesOf}. A phase the load imbalance would carry past
 *  `limitA` is held at it and the rest goes to the other phases by weight
 *  (#846), so the phases still add up to `acceptedW`. */
function phaseDetailOf(
  realism: MeterRealism | undefined,
  electrical: Partial<EVSettings>,
  voltageV: [number, number, number] | null,
  acceptedW: number,
  limitA: number,
  seed: number,
  bucket: number,
): PhaseDetail | null {
  const config = realism?.phases;
  if (!config || !voltageV) return null;
  const powerFactor = effectivePowerFactor(electrical);
  const weights = [21, 22, 23].map((channel) =>
    phaseSwing(seed, bucket, channel, config.loadImbalancePct),
  );
  const capW = voltageV.map((v) => limitA * v * powerFactor);
  const powerW: [number, number, number] = [0, 0, 0];
  let free = [0, 1, 2];
  let remainingW = acceptedW;
  while (free.length > 0) {
    const weightSum = free.reduce((sum, i) => sum + weights[i], 0);
    const share = (i: number) => (remainingW * weights[i]) / weightSum;
    const over = free.filter((i) => share(i) > capW[i]);
    if (over.length === 0) {
      for (const i of free) powerW[i] = share(i);
      break;
    }
    for (const i of over) {
      powerW[i] = capW[i];
      remainingW -= capW[i];
    }
    free = free.filter((i) => !over.includes(i));
  }
  const currentA = powerW.map((p, i) =>
    p > 0 ? p / (voltageV[i] * powerFactor) : 0,
  ) as [number, number, number];
  // Phasors 120 degrees apart: |a - b|^2 = a^2 + b^2 + ab.
  const between = (a: number, b: number) => Math.sqrt(a * a + b * b + a * b);
  return {
    voltageV,
    lineToLineV: [
      between(voltageV[0], voltageV[1]),
      between(voltageV[1], voltageV[2]),
      between(voltageV[2], voltageV[0]),
    ],
    currentA,
    powerW,
    lineToLine: config.lineToLine !== false,
  };
}
