import type { EventEmitter } from "../../shared/EventEmitter";
import type { StationTimers } from "../services/StationTimers";
import type { Transaction } from "./Transaction";
import type { EVSettings } from "./EVSettings";
import type { MeterRealism } from "./MeterRealism";
import type { OperatingPoint } from "./OperatingPoint";
import { resolveSessionIntent, type SessionIntent } from "./SessionIntent";
import type { ConnectorEvents } from "./ConnectorEvents";
import type { DeliveryPlan } from "./DeliveryPlan";
import { ImportIntegral } from "./ImportIntegral";

/** What the energy and SoC bookkeeping needs from the connector that owns it. */
export interface ConnectorEnergyHost {
  now(): number;
  meterValueWh(): number;
  setMeterValueWh(value: number): void;
  socPercent(): number | null;
  setSocPercent(value: number | null): void;
  /**
   * Whether the current `socPercent` is waiting for the transaction that
   * starts next, rather than describing one that has already run.
   *
   * `stopTransaction` deliberately leaves `socPercent` in place — the
   * disconnect/reconnect paths and post-boot StatusNotifications describe the
   * connector with it — so at the moment a new transaction begins the value on
   * the connector may belong to the car that just left. The charging curve is
   * evaluated against it from the first scheduler interval, the interval that
   * sets the session's opening power, and with meter/SoC sync off nothing
   * would ever correct it (#301).
   *
   * Exactly one bit decides that, and it is set at the one place every SoC
   * write passes through, by asking whether a transaction was running at the
   * moment of the write:
   *
   * - Written while the connector was **idle** — typed into the side panel
   *   before pressing Start, or handed to `startTransaction` as `initialSoc`,
   *   which `ChargePoint` writes through the `soc` setter just before
   *   `beginTransaction` — it is a statement about the car plugged in now, and
   *   waits. `beginTransaction` keeps it and **claims** it, clearing the bit so
   *   it cannot be claimed twice.
   * - Written while a **session was running**, or derived from the energy
   *   register, it describes that session's car. Once that session ends it is
   *   a leftover, and `beginTransaction` replaces it with
   *   `transaction.initialSoc ?? evSettings.initialSoc`.
   *
   * One bit, not three states: how the value arrived — meter or human — turned
   * out never to change what happens to it, and a three-state model that only
   * two states of collapsed cleanly onto the disk let a session-owned SoC come
   * back from a restart looking like a pending one.
   */
  socAwaitsNextTransaction(): boolean;
  setSocAwaitsNextTransaction(value: boolean): void;
  patchTransaction(fields: Partial<Record<keyof Transaction, unknown>>): void;
  exportWh(): number;
  exportRegisterWh(): number;
  setExportWh(value: number): void;
  exportTickedAt(): number | null;
  setExportTickedAt(value: number | null): void;
  socMeterSyncEnabled(): boolean;
  meterRealism(): MeterRealism | undefined;
  evSettings(): EVSettings;
  transaction(): Transaction | null;
  sessionIntent(): SessionIntent;
  operatingPoint(): OperatingPoint;
  /** What the power depends on from `at` on (`meter.energyFromPower`). */
  deliveryPlan(at: number): DeliveryPlan;
  hasPassed(armedAt: number): boolean;
  /** Make a change to something the power depends on (`Connector.change`). */
  change(make: () => void): void;
  /** See {@link ImportIntegralHost.beforeSecond}. */
  beforeRegisterSecond(at: number): void;
  /** Something the power or the vehicle depends on changed. */
  conditionsChanged(): void;
  /** Whether somebody listens to every register and SoC change. */
  energyFollowed(): boolean;
  isMeterSchedulerActive(): boolean;
  stopMeterScheduler(): void;
  emit: EventEmitter<ConnectorEvents>["emit"];
  /** The station's timers, and the name of this connector's import tick in
   *  them. */
  timers(): StationTimers;
  importTimerName(): string;
  /** MaxEnergyOnInvalidId (E05.FR.03): the register ceiling, if any. */
  invalidIdHoldAtWh(): number | null;
  energyHeldForInvalidId(): boolean;
  /** Marks the allowance used up once the register reaches it. */
  invalidIdAllowanceUsedUp(): boolean;
}

/**
 * Register energy, export integration, SoC derivation and the auto-stop at the
 * target SoC. Moved verbatim out of `Connector` (#877); the fields stay on the
 * connector and are reached through the host.
 */
export class ConnectorEnergy {
  /** Register values the last Interval sample of each stream was measured
   *  from (#615): one baseline per stream (sampled, aligned, transaction-end
   *  history), so two readers never share one. */
  private intervalBaselines = new Map<
    string,
    { key: string; importWh: number; exportWh: number }
  >();

  /** `meter.energyFromPower`: the import register as the integral of the
   *  power. */
  readonly integral: ImportIntegral;

  constructor(private readonly host: ConnectorEnergyHost) {
    this.integral = new ImportIntegral({
      now: () => host.now(),
      hasPassed: (armedAt) => host.hasPassed(armedAt),
      integrating: () => this.energyFromPower() && host.transaction() !== null,
      energy: () => ({
        registerWh: host.meterValueWh(),
        soc: host.socPercent(),
      }),
      planAt: (at) => host.deliveryPlan(at),
      followed: () => host.energyFollowed(),
      actsAtWh: () => this.actsAtWh(),
      deliver: (registerWh) => this.applyDeliveredRegister(registerWh),
      move: (registerWh) => this.moveRegister(registerWh),
      moved: () => host.emit("energyMoved", {}),
      beforeSecond: (at) => host.beforeRegisterSecond(at),
      started: () => host.conditionsChanged(),
      timers: () => host.timers(),
      timerName: () => host.importTimerName(),
    });
  }

  /** Whether the import register integrates the reported power
   *  (`meter.energyFromPower`) instead of following the meter strategy. */
  energyFromPower(): boolean {
    return this.host.meterRealism()?.energyFromPower === true;
  }

  /** The meter strategy's tick: it writes the register, except under
   *  `meter.energyFromPower`, where the integral does and the tick only paces
   *  the samples. */
  deliverTick(value: number): void {
    if (this.energyFromPower()) this.integral.integrate();
    else this.applyDeliveredRegister(value);
  }

  /** Writes a register value the way the meter strategy's tick does.
   *  MaxEnergyOnInvalidId (E05.FR.03): the register stops at the allowance,
   *  not one tick past it. */
  private applyDeliveredRegister(value: number): void {
    const hold = this.host.invalidIdHoldAtWh();
    this.applyMeterValue(
      hold !== null && !this.host.energyHeldForInvalidId()
        ? Math.min(value, hold)
        : value,
    );
    this.host.invalidIdAllowanceUsedUp();
  }

  /** The register value the station has to act at: where the hold for an
   *  unaccepted id begins, or shortly before the auto-stop at the target SoC;
   *  `Infinity` for neither. */
  private actsAtWh(): number {
    const hold = this.host.energyHeldForInvalidId()
      ? null
      : this.host.invalidIdHoldAtWh();
    const { stopAtTarget, targetSoc } = this.host.sessionIntent();
    const stops =
      stopAtTarget &&
      targetSoc !== undefined &&
      this.host.isMeterSchedulerActive();
    return Math.min(
      hold ?? Infinity,
      stops ? this.registerWhAtSoc(targetSoc) : Infinity,
    );
  }

  /** The register value below which {@link effectiveSocPercent} is certain to
   *  be under `soc`, `Infinity` when the register does not move it there. */
  registerWhAtSoc(soc: number): number {
    const reported = this.host.socPercent();
    if (reported !== null && !this.host.socMeterSyncEnabled()) {
      return reported >= soc ? 0 : Infinity;
    }
    const at = this.meterWhForSoc(soc);
    return at === null ? Infinity : at - 1;
  }

  /** Integrate the export power since the previous tick. Called at the start
   *  of every register tick; a no-op without a discharge term. */
  integrateExport(): void {
    const realism = this.host.meterRealism();
    if (!realism?.export && !realism?.bidirectional) return;
    this.host.change(() => this.moveExport(realism));
  }

  private moveExport(realism: MeterRealism): void {
    const now = this.host.now();
    const point = this.host.operatingPoint();
    if (this.host.exportTickedAt() !== null && point.exportW > 0) {
      const movedWh =
        (point.exportW * (now - this.host.exportTickedAt()!)) / 3_600_000;
      this.host.setExportWh(this.host.exportWh() + movedWh);
      // A discharge setpoint takes the energy out of the vehicle's battery
      // (#1159); the forced export of #615 never moved the SoC and still
      // does not.
      if (!realism.export) this.discharge(movedWh);
    }
    this.host.setExportTickedAt(now);
  }

  /** Energy a discharge setpoint took out of the battery in the session
   *  `dischargedKey` names (#1159), in Wh. */
  private dischargedWh = 0;
  private dischargedKey = "none";

  private sessionKey(): string {
    return String(this.host.transaction()?.startTime?.getTime() ?? "none");
  }

  /** What this session discharged so far, in Wh; 0 for a new session. */
  private sessionDischargedWh(): number {
    return this.dischargedKey === this.sessionKey() ? this.dischargedWh : 0;
  }

  /** Book `wh` discharged and let the SoC follow when it is derived from the
   *  meter (the same switch as on the import side). */
  private discharge(wh: number): void {
    this.dischargedWh = this.sessionDischargedWh() + wh;
    this.dischargedKey = this.sessionKey();
    if (!this.host.socMeterSyncEnabled()) return;
    const derived = this.socFromMeterValue(this.host.meterValueWh());
    if (derived !== null && this.host.socPercent() !== derived) {
      this.host.setSocPercent(derived);
      this.host.emit("socChange", { soc: derived });
    }
  }

  /**
   * The energy moved since the previous Interval sample (#615,
   * `Energy.Active.{Import,Export}.Interval`), then start a new interval. The
   * first Interval sample of a transaction starts at its `meterStart` (import)
   * or at the export register as it reads then. Called by the
   * sample builder only when an Interval measurand is asked for.
   */
  takeIntervalEnergyWh(stream = "sampled"): {
    importWh: number;
    exportWh: number;
  } {
    const key = String(this.host.transaction()?.startTime?.getTime() ?? "none");
    const importNow = this.host.meterValueWh();
    const exportNow = this.host.exportRegisterWh();
    const previous = this.intervalBaselines.get(stream);
    const start =
      previous?.key === key
        ? previous
        : {
            key,
            importWh: this.host.transaction()?.meterStart ?? importNow,
            exportWh: exportNow,
          };
    this.intervalBaselines.set(stream, {
      key,
      importWh: importNow,
      exportWh: exportNow,
    });
    return {
      importWh: Math.max(0, importNow - start.importWh),
      exportWh: Math.max(0, exportNow - start.exportWh),
    };
  }

  socFromMeterValue(meterValueWh: number): number | null {
    const transactionCapacity = this.host.transaction()?.batteryCapacityKwh;
    const capacity =
      transactionCapacity && transactionCapacity > 0
        ? transactionCapacity
        : this.host.evSettings().batteryCapacityKwh;
    if (capacity <= 0) return null;

    const initial = this.host.sessionIntent().initialSoc ?? 0;
    const meterStart = this.host.transaction()?.meterStart ?? 0;
    // Net of what a discharge setpoint took back out (#1159; 0 otherwise).
    const deliveredKWh =
      (Math.max(0, meterValueWh - meterStart) - this.sessionDischargedWh()) /
      1000;
    const derived = initial + (deliveredKWh / capacity) * 100;
    return Math.min(100, Math.max(0, derived));
  }

  applyMeterValue(value: number): void {
    // OCPP 1.6 register meter values — StartTransaction.meterStart,
    // StopTransaction.meterStop and MeterValues sampled values for
    // Energy.Active.Import.Register — are integer watt-hours. The auto-meter
    // curve interpolates in kWh and can yield a fractional Wh, so round to an
    // integer here. A fractional meterStop is rejected by a strict CSMS with a
    // FormationViolation ("cannot unmarshal number … into … of type int"),
    // which silently strands the transaction in "Charging".
    const meterValueWh = Math.round(value);
    this.host.setMeterValueWh(meterValueWh);
    this.host.emit("meterValueChange", { meterValue: meterValueWh });
    if (this.syncSoc()) {
      this.host.emit("socChange", { soc: this.host.socPercent() });
    }
    this.checkAutoStop();
  }

  /** {@link applyMeterValue} for a register nobody follows, at a value nothing
   *  acts on. */
  private moveRegister(meterValueWh: number): void {
    this.host.setMeterValueWh(meterValueWh);
    this.syncSoc();
  }

  /** The SoC follows the meter from now on, starting with what it reads. */
  followMeter(): void {
    if (this.syncSoc()) {
      this.host.emit("socChange", { soc: this.host.socPercent() });
    }
  }

  /**
   * Mirror the meter value into SoC when the UI has flipped Sync on; returns
   * whether it moved. We do it here (not just in UI handlers) so the
   * scenario's auto-meter scheduler and any other domain caller also drive
   * SoC. capacity=0 means we have no way to convert: leave SoC untouched in
   * that case.
   */
  private syncSoc(): boolean {
    if (!this.host.socMeterSyncEnabled()) return false;
    const derived = this.socFromMeterValue(this.host.meterValueWh());
    if (derived === null || this.host.socPercent() === derived) return false;
    this.host.setSocPercent(derived);
    this.host.setSocAwaitsNextTransaction(false);
    return true;
  }

  /**
   * Effective SoC used for the auto-stop check. Prefers the explicit
   * `socPercent` (manual override, or values reported via MeterValue
   * SoC samples) and falls back to the value implied by the meter
   * (initialSoc + deliveredKWh / capacityKWh × 100).
   */
  effectiveSocPercent(): number | null {
    if (this.host.socPercent() !== null) return this.host.socPercent();
    return this.socFromMeterValue(this.host.meterValueWh());
  }

  /** The register with every second that passed in it, without the span since
   *  the last of them. */
  registerWh(): number {
    this.integral.catchUp();
    return this.host.meterValueWh();
  }

  /** {@link effectiveSocPercent} at the register {@link registerWh} gives. */
  currentSocPercent(): number | null {
    this.integral.catchUp();
    return this.effectiveSocPercent();
  }

  /**
   * If `stopAtTargetSoc` is enabled and the connector has hit its target,
   * stop the in-flight meter scheduler and fire `autoStopRequested` so
   * the ChargePoint can end the transaction.
   */
  checkAutoStop(): void {
    if (!this.host.transaction()) return;
    if (!this.host.sessionIntent().stopAtTarget) return;
    if (!this.host.isMeterSchedulerActive()) return;
    const current = this.effectiveSocPercent();
    if (current === null) return;
    const targetSoc = this.host.sessionIntent().targetSoc;
    if (targetSoc === undefined || current < targetSoc) return;

    // We've reached or exceeded the target SoC. A coarse curve / increment tick
    // can land WELL past the target in a single step (e.g. 95% when the target
    // is 80%), and we only stop *after* the value was applied — so clamp the
    // meter back to the energy for exactly the target SoC and re-sync before
    // stopping. Otherwise the session ends at the overshot value (#105).
    const targetMeterWh = this.meterWhForSoc(targetSoc);
    if (targetMeterWh !== null && this.host.meterValueWh() > targetMeterWh) {
      this.host.setMeterValueWh(targetMeterWh);
      this.host.emit("meterValueChange", {
        meterValue: targetMeterWh,
      });
      if (this.host.socMeterSyncEnabled()) {
        const derived = this.socFromMeterValue(targetMeterWh);
        if (derived !== null && this.host.socPercent() !== derived) {
          this.host.setSocPercent(derived);
          this.host.emit("socChange", { soc: derived });
        }
      }
    }

    this.host.stopMeterScheduler();
    this.host.setExportTickedAt(null);
    this.host.emit("autoStopRequested", {
      reason: "targetSocReached",
    });
  }

  /**
   * Inverse of {@link socFromMeterValue}: the integer meter Wh corresponding to
   * exactly `soc` percent, using the same capacity / initialSoc / meterStart
   * inputs so the round-trip is consistent. Returns null when capacity is
   * unknown.
   */
  meterWhForSoc(soc: number): number | null {
    const transactionCapacity = this.host.transaction()?.batteryCapacityKwh;
    const capacity =
      transactionCapacity && transactionCapacity > 0
        ? transactionCapacity
        : this.host.evSettings().batteryCapacityKwh;
    if (capacity <= 0) return null;
    const initial = this.host.sessionIntent().initialSoc ?? 0;
    const meterStart = this.host.transaction()?.meterStart ?? 0;
    const deliveredKWh =
      ((soc - initial) / 100) * capacity + this.sessionDischargedWh() / 1000;
    if (deliveredKWh <= 0) return meterStart;
    return Math.round(meterStart + deliveredKWh * 1000);
  }

  /**
   * Replace a SoC left over from the previous session with this session's
   * opening value, before the meter scheduler's first interval runs.
   *
   * `stopTransaction` intentionally leaves `socPercent` alone, so a connector
   * that finished at 82% still reads 82% when the next car plugs in. Every
   * other part of the domain already treats
   * `transaction.initialSoc ?? evSettings.initialSoc` as the new session's
   * starting point — `socFromMeterValue` computes exactly that on the first
   * meter tick — so the curve was being evaluated against the wrong battery
   * for precisely one interval, the one that sets the opening power (#301).
   * This does the same reset one tick earlier, and does it whether or not
   * meter/SoC sync is on: with sync off nothing would ever have corrected it.
   *
   * A `"pending"` SoC is kept and claimed for this session: it was set while
   * the connector was idle, so it describes the car plugged in now — typed
   * into the side panel before pressing Start, or handed to
   * `startTransaction` as `initialSoc`, which the ChargePoint writes through
   * the `soc` setter just before this runs. Everything else belongs to a
   * session that has ended and is replaced. That is what closes the leak an
   * explicit `initialSoc` used to have: it arrives `"pending"`, becomes
   * `"session"` here, and the *next* `beginTransaction` therefore treats it as
   * the leftover it has become rather than as a fresh statement about a new
   * car.
   */
  openSessionSoc(transaction: Transaction): void {
    if (this.host.socAwaitsNextTransaction()) {
      this.host.setSocAwaitsNextTransaction(false);
      // Keeping the value is not enough: it also has to become what this
      // session computes from. `socFromMeterValue` derives SoC as
      // `transaction.initialSoc ?? evSettings.initialSoc` plus delivered
      // energy, so with meter/SoC sync on — the default — the very first meter
      // update recomputed from the EV default and overwrote the operator's
      // number. Owning the value and being the baseline are different
      // questions, and answering only the first left the curve and the
      // auto-stop running on a figure nobody entered (#301). Adopting it here
      // makes every derivation agree by construction, and it rides along in
      // the persisted transaction so a restart keeps the same answer.
      // Unconditionally, not only when the transaction named none: a claimed
      // pending value *is* this session's opening SoC, so the two must not be
      // able to disagree. On the real path they never do —
      // `ChargePoint.startTransaction` writes its `initialSoc` through the
      // `soc` setter moments before this runs, so the assignment is a no-op —
      // and where they could, the connector's own value is the later statement
      // and the one the operator can see.
      if (this.host.socPercent() !== null) {
        this.host.patchTransaction({ initialSoc: this.host.socPercent() });
      }
      return;
    }
    const opening = resolveSessionIntent(
      transaction,
      this.host.evSettings(),
    ).initialSoc;
    if (opening === undefined) {
      // No opening value anywhere, and the SoC on hand belongs to a session
      // that has ended — so there is nothing to replace it *with*, and keeping
      // it would open the transaction on the previous session's battery, which
      // is exactly what this method exists to prevent. Every other derivation
      // already treats the absent case as `0`: `socFromMeterValue` computes
      // `transaction.initialSoc ?? evSettings.initialSoc ?? 0`, and
      // `resolveSocForCurve` falls back the same way. Clearing to `null` makes
      // the curve and the auto-stop read that same fallback from the first
      // tick instead of the leftover — with meter/SoC sync on the leftover
      // survived exactly one interval, the one that sets the opening power,
      // and with sync off it survived the whole session (#301).
      //
      // `null`, not `0`: "not reported" is what we know, and every reader
      // already resolves it to `0`. This also makes the `undefined` case agree
      // with a JSON `null` `initialSoc`, which reaches the assignment below
      // and clears the value already.
      //
      // `EVSettings.initialSoc` is typed `number`, so TypeScript believes this
      // is unreachable. Until #333 it was not: `applyDefaultEvSettings`
      // replaced the settings wholesale, so an `ev_settings.apply_default`
      // that omitted `initialSoc` landed here. Both entry points now merge
      // (`applyEvSettingsOverride` onto the current settings,
      // `applyDefaultEvSettings` onto `defaultEVSettings`), so no known write
      // drops it. The branch stays as the guard for settings cast past the
      // type: the `evSettings` setter refuses a `null` required field, not an
      // absent one.
      if (this.host.socPercent() !== null) {
        this.host.setSocPercent(null);
        this.host.emit("socChange", { soc: null });
      }
      return;
    }
    if (this.host.socPercent() === opening) return;
    this.host.setSocPercent(opening);
    this.host.emit("socChange", { soc: opening });
  }
}
