import type { Logger } from "../../shared/Logger";
import {
  type AutoMeterValueConfig,
  getMeterValueAtTime,
} from "./MeterValueCurve";
import { realClock } from "../../shared/clock";
import type { SimClock } from "../../shared/clock";
import { StationTimers } from "../services/StationTimers";

export type MeterValueStrategy =
  | {
      kind: "curve";
      config: AutoMeterValueConfig;
      maxTimeSeconds?: number; // Maximum time to run (0 = unlimited)
      maxValue?: number; // Maximum meter value in Wh (0 = unlimited)
    }
  | {
      kind: "increment";
      intervalSeconds: number;
      incrementValue: number;
      maxTimeSeconds?: number; // Maximum time to run (0 = unlimited)
      maxValue?: number; // Maximum meter value in Wh (0 = unlimited)
      sendMeterValues?: boolean; // false = update local register only
    };

interface MeterValueSchedulerCallbacks {
  getCurrentValue(): number;
  updateValue(value: number): void;
  onSend(connectorId: number): void;
  /**
   * Optional cap (in watts) the active OCPP charging profile imposes at the
   * current instant. Recomputed every tick so a Recurring/Absolute schedule
   * that changes period mid-transaction is respected. Return `Infinity` for
   * "uncapped" (no profile active). Return `0` to pause delivery (the
   * connector will continue ticking but won't add energy — the surrounding
   * domain handles the SuspendedEVSE transition).
   */
  getScheduleLimitWatts?(): number;
  /**
   * Multiplier on the energy a tick adds (meter ramp-up and fluctuation,
   * #614): the power the sample reports and the energy the register adds are
   * then one quantity. Absent, or exactly 1, leaves a tick untouched.
   */
  getDeliveryFactor?(): number;
  /** Called at the start of every tick, before anything is read. */
  onTick?(): void;
}

export class MeterValueScheduler {
  /** The tick the armed deadline runs. */
  private tick: (() => void) | null = null;
  private startTimestamp: number | null = null;

  /**
   * Sub-watt-hour energy delivered but not yet representable in the register,
   * carried from one tick to the next (#301).
   *
   * `Connector.applyMeterValue` rounds every value it is handed to an integer
   * watt-hour, because a fractional `meterStop` is rejected by a strict CSMS
   * with a FormationViolation, and it is that rounded value the next tick
   * reads back as "current". Without a carry the fraction is not deferred, it
   * is destroyed: a per-tick delta below 0.5 Wh rounds away every time and the
   * register never moves again. A charging curve tapering below 1800 W with a
   * 1-second interval delivers under 0.5 Wh per tick, so this is reachable
   * with ordinary settings — the meter and the SoC would freeze while
   * `Power.Active.Import` still reported real power.
   *
   * Always in `[-0.5, 0.5)`, being `raw − round(raw)`, so the register it
   * feeds tracks the true delivered energy to within half a watt-hour no
   * matter how many ticks pass. Reset whenever the scheduler starts or stops:
   * a new session starts from a whole watt-hour.
   */
  private carryWh = 0;

  /**
   * What to add to the curve's ordinate so that its first point lands on the
   * register the session started from: `register at start − curve value at
   * start` (#301).
   *
   * `Energy.Active.Import.Register` is cumulative across the whole life of the
   * connector — OCPP never resets it, and `StartTransaction` records
   * `meterStart` as whatever it already reads — while a curve describes one
   * session. Treating the curve's output as the register itself was only ever
   * right for a connector's *first* session: on the second, the uncapped
   * branch assigned a value below `meterStart`, a register running backwards
   * that makes `meterStop < meterStart`, and the capped branch saw a negative
   * delta, clamped it away and froze delivery until the curve climbed back
   * past the old register — or forever, once the register had passed the
   * curve's maximum.
   *
   * Subtracting the curve's own starting ordinate is the other half of that.
   * Adding the register alone assumed every curve begins at zero; a curve is
   * free not to — only negative and descending ordinates are out of contract
   * (#332), and the editor's own number inputs carry no `min`, so it can
   * write one anyway — and a connector at 50 kWh running a 50→60 kWh curve
   * would jump
   * straight to 100 kWh and deliver twice the energy the curve describes.
   * "Session-relative" means offset by the curve's value at session start, not
   * by the register; the two coincide only for a zero-based curve, which is
   * why the missing half went unnoticed.
   *
   * With the offset, the curve means "energy delivered in this session",
   * which is what `meterStop − meterStart` already means, and its shape is
   * preserved wherever its ordinates begin. A zero-based curve on an empty
   * register is unchanged, since the offset is then 0.
   */
  private curveOffsetWh = 0;

  /** The curve's value at the previous tick (#614), for scaling one tick's
   *  energy; null before the first tick. */
  private lastIdealWh: number | null = null;

  /**
   * Set once a charging-profile or charger cap held a curve tick below the
   * curve (a 0 W profile, SuspendedEVSE, a cap under the curve's slope). From
   * then on every tick adds the curve's own increment to what was delivered
   * instead of jumping to the curve's absolute trajectory: the energy a pause
   * withheld is lost, not owed, so the register never catches up in one tick
   * at a power nothing reports. A session that was never held keeps the
   * absolute trajectory, value for value. Reset on start and stop.
   */
  private behindCurve = false;

  constructor(
    private readonly connectorId: number,
    private readonly callbacks: MeterValueSchedulerCallbacks,
    private readonly logger?: Logger,
    private readonly clock: SimClock = realClock,
    private readonly timers: StationTimers = new StationTimers(clock),
  ) {}

  /** Armed (and its handler registered) when a strategy starts; an idle
   *  connector holds neither. */
  private arm(periodMs: number): void {
    this.timers.register(this.timerName, () => this.tick?.());
    this.timers.armEvery(this.timerName, periodMs);
  }

  /** Its deadline in the station's timers. */
  private get timerName(): string {
    return `meterTick:${this.connectorId}`;
  }

  start(strategy: MeterValueStrategy): void {
    this.stop();
    this.carryWh = 0;
    // Captured before the first tick: what the curve's first point has to be
    // shifted by to land on the register this session starts from (#301).
    this.curveOffsetWh =
      strategy.kind === "curve"
        ? this.callbacks.getCurrentValue() -
          getMeterValueAtTime(0, strategy.config) * 1000
        : 0;
    this.lastIdealWh =
      strategy.kind === "curve"
        ? this.curveOffsetWh + getMeterValueAtTime(0, strategy.config) * 1000
        : null;

    if (strategy.kind === "curve") {
      const { config } = strategy;
      if (!config.enabled) {
        this.logger?.info?.(
          `[MeterValueScheduler] Curve strategy disabled for connector ${this.connectorId}`,
        );
        return;
      }

      this.startTimestamp = this.clock.now();
      const intervalMs = config.autoCalculateInterval
        ? this.calculateAutoInterval(config)
        : Math.max(1000, config.intervalSeconds * 1000);

      this.logger?.info?.(
        `[MeterValueScheduler] Starting curve strategy for connector ${this.connectorId} interval=${intervalMs}ms`,
      );

      this.tick = () => this.tickCurve(config);
      this.arm(intervalMs);
      return;
    }

    const intervalMs = Math.max(1000, strategy.intervalSeconds * 1000);
    this.logger?.info?.(
      `[MeterValueScheduler] Starting increment strategy for connector ${this.connectorId} interval=${intervalMs}ms increment=${strategy.incrementValue} maxTime=${strategy.maxTimeSeconds || "unlimited"} maxValue=${strategy.maxValue || "unlimited"}`,
    );

    this.startTimestamp = this.clock.now();
    this.tick = () => this.tickIncrement(strategy);
    this.arm(intervalMs);
  }

  private tickIncrement(
    strategy: Extract<MeterValueStrategy, { kind: "increment" }>,
  ): void {
    this.callbacks.onTick?.();
    // Check max time
    if (
      strategy.maxTimeSeconds &&
      strategy.maxTimeSeconds > 0 &&
      this.startTimestamp
    ) {
      const elapsedSeconds = (this.clock.now() - this.startTimestamp) / 1000;
      if (elapsedSeconds >= strategy.maxTimeSeconds) {
        this.logger?.info?.(
          `[MeterValueScheduler] Max time reached (${strategy.maxTimeSeconds}s) for connector ${this.connectorId}, stopping`,
        );
        this.stop();
        return;
      }
    }

    const current = this.callbacks.getCurrentValue();

    // Check max value before incrementing. Judged on the delivered energy —
    // the register plus the fraction the last rounding could not publish — not
    // on the published integer, for the same reason the post-tick check below
    // is (#301).
    if (
      strategy.maxValue &&
      strategy.maxValue > 0 &&
      current + this.carryWh >= strategy.maxValue
    ) {
      this.logger?.info?.(
        `[MeterValueScheduler] Max value reached (${strategy.maxValue}Wh) for connector ${this.connectorId}, stopping`,
      );
      this.stop();
      return;
    }

    // Apply the OCPP charging profile limit (§5.16 / §5.10) as a per-tick
    // cap. Configured increment is what the scenario WOULD draw; the schedule
    // throttles down to whatever the profile allows right now. limit=0 means
    // paused (we still tick so a later period can resume delivery).
    const cap = this.callbacks.getScheduleLimitWatts?.() ?? Infinity;
    const factor = this.callbacks.getDeliveryFactor?.() ?? 1;
    let effectiveIncrement =
      factor === 1 ? strategy.incrementValue : strategy.incrementValue * factor;
    if (cap !== Infinity) {
      const allowedIncrementWh = (cap * strategy.intervalSeconds) / 3600; // P×t → energy (Wh)
      // The ramp / fluctuation factor already scaled `effectiveIncrement`;
      // the cap only bounds it (#614: the register integrates the reported
      // power, also under the charger cap).
      effectiveIncrement = Math.min(effectiveIncrement, allowedIncrementWh);
      if (effectiveIncrement < 0) effectiveIncrement = 0;
    }

    // `current` is the rounded register; `carryWh` is the fraction the last
    // rounding could not represent. Adding it back before rounding again is
    // what lets an increment smaller than 0.5 Wh — a curve-throttled tick on a
    // 1-second interval — still move the register, every other tick or every
    // fourth, instead of never (#301).
    const raw = current + this.carryWh + effectiveIncrement;

    // Cap at maxValue if specified
    const cappedRaw =
      strategy.maxValue && strategy.maxValue > 0
        ? Math.min(raw, strategy.maxValue)
        : raw;
    const finalValue = Math.round(cappedRaw);
    this.carryWh = cappedRaw - finalValue;

    this.callbacks.updateValue(finalValue);
    if (strategy.sendMeterValues !== false) {
      this.callbacks.onSend(this.connectorId);
    }

    // Judged on `cappedRaw`, the energy actually delivered, not on the integer
    // that was published. A fractional `maxValue` below the next half-watt-hour
    // boundary — 10.4 Wh, from a direct caller or an imported scenario — is
    // reached exactly by `cappedRaw` and then rounds down to 10, so a check on
    // the published value would never fire and the scheduler would tick
    // forever, republishing the same 10 (#301). The register stays integral;
    // only the stop condition looks at the fraction.
    if (
      strategy.maxValue &&
      strategy.maxValue > 0 &&
      cappedRaw >= strategy.maxValue
    ) {
      this.logger?.info?.(
        `[MeterValueScheduler] Max value reached (${strategy.maxValue}Wh) for connector ${this.connectorId}, stopping`,
      );
      this.stop();
    }
  }

  stop(): void {
    this.timers.cancel(this.timerName);
    this.tick = null;
    this.startTimestamp = null;
    this.carryWh = 0;
    this.curveOffsetWh = 0;
    this.lastIdealWh = null;
    this.behindCurve = false;
  }

  isActive(): boolean {
    return this.timers.isArmed(this.timerName);
  }

  cleanup(): void {
    this.stop();
  }

  private tickCurve(config: AutoMeterValueConfig): void {
    if (!this.startTimestamp) return;
    this.callbacks.onTick?.();

    const elapsedMs = this.clock.now() - this.startTimestamp;
    const elapsedSeconds = elapsedMs / 1000;
    // The trajectory this session delivers, shifted so the curve's own first
    // point sits on the register the session started from. Without the shift
    // the curve is an absolute value, which rewinds a cumulative register on
    // every session after the first — and shifting by the register alone
    // double-counts a curve whose ordinates do not begin at zero (#301).
    const idealWh =
      this.curveOffsetWh + getMeterValueAtTime(elapsedSeconds, config) * 1000;
    let rawNext = idealWh;
    // A ramp or a fluctuation scales the energy of this tick, not the curve's
    // absolute trajectory: the register then adds the integral of the power
    // reported (#614). Untouched when the factor is exactly 1 and no cap has
    // held the register below the curve yet.
    const factor = this.callbacks.getDeliveryFactor?.() ?? 1;
    if (factor !== 1 || this.behindCurve) {
      const previousIdeal = this.lastIdealWh ?? idealWh;
      const delivered = this.callbacks.getCurrentValue() + this.carryWh;
      rawNext = delivered + Math.max(0, idealWh - previousIdeal) * factor;
    }
    this.lastIdealWh = idealWh;

    // Apply the OCPP charging profile cap by clamping the per-tick delta. The
    // bezier curve dictates an "ideal" trajectory; if the schedule says we
    // can only deliver P watts right now, the actual delta must not exceed
    // P × interval / 3600 Wh.
    const cap = this.callbacks.getScheduleLimitWatts?.() ?? Infinity;
    if (cap !== Infinity) {
      const intervalSec = config.autoCalculateInterval
        ? this.calculateAutoInterval(config) / 1000
        : Math.max(1, config.intervalSeconds);
      // The register plus the fraction the last rounding dropped: the energy
      // actually delivered so far. Clamping against the rounded register alone
      // would discard every capped delta below 0.5 Wh instead of deferring it,
      // freezing the meter under a low cap (#301).
      const delivered = this.callbacks.getCurrentValue() + this.carryWh;
      const maxIncrement = Math.max(0, (cap * intervalSec) / 3600);
      // `rawNext` is the absolute trajectory on an untouched tick and the
      // relative one otherwise; either way it is the uncapped target.
      const wanted = rawNext - delivered;
      if (maxIncrement < wanted) this.behindCurve = true;
      rawNext = delivered + Math.min(wanted, maxIncrement);
      // Guards the *capped* arithmetic only: a cap below the trajectory's
      // slope must not be read as a negative delta. It is deliberately not
      // the curve's monotonicity guarantee — that lives at the boundary, in
      // `normalizeCurvePoints`, so it holds for the uncapped tick below and
      // for the k6 export, neither of which reaches this line
      // (#332).
      rawNext = Math.max(delivered, rawNext);
    }

    const newValueWh = Math.round(rawNext);
    this.carryWh = rawNext - newValueWh;

    this.callbacks.updateValue(newValueWh);
    this.callbacks.onSend(this.connectorId);
  }

  private calculateAutoInterval(config: AutoMeterValueConfig): number {
    const points = [...config.curvePoints].sort((a, b) => a.time - b.time);
    if (points.length < 2) {
      return 10 * 1000; // default 10s
    }

    // Curve times are seconds (`CurvePoint.time`): about 100 samples over the
    // curve, between 5 s and 60 s apart.
    const durationSeconds =
      points[points.length - 1].time - points[0].time || 1;

    const intervalSeconds = Math.max(5, Math.min(60, durationSeconds / 100));

    return intervalSeconds * 1000;
  }
}
