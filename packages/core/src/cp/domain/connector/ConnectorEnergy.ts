import type { EventEmitter } from "../../shared/EventEmitter";
import type { StationTimers } from "../services/StationTimers";
import type { Transaction } from "./Transaction";
import type { EVSettings } from "./EVSettings";
import type { MeterRealism } from "./MeterRealism";
import type { OperatingPoint } from "./OperatingPoint";
import { resolveSessionIntent, type SessionIntent } from "./SessionIntent";
import type { ConnectorEvents } from "./ConnectorEvents";

/** How far the import register has integrated the power
 *  (`meter.energyFromPower`), as a snapshot carries it. */
export interface MeteringProgress {
  /** The instant the register was last integrated to (epoch ms). */
  readonly integratedAt: number;
  /** What is above (or below) the whole watt-hours it shows. */
  readonly carryWh: number;
}

/** What the integral runs on between two reads, in ms. */
const IMPORT_TICK_MS = 1000;

/** What the energy and SoC bookkeeping needs from the connector that owns it. */
export interface ConnectorEnergyHost {
  now(): number;
  meterValueWh(): number;
  setMeterValueWh(value: number): void;
  socPercent(): number | null;
  setSocPercent(value: number | null): void;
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

  /** `meter.energyFromPower`: the instant the import register was last
   *  integrated to; `null` outside a transaction. */
  private importTickedAt: number | null = null;
  /** The fraction of a watt-hour the last integration could not publish in
   *  the integer register, carried to the next one. */
  private importCarryWh = 0;
  /** The handler of the 1 s deadline that integrates the reported power into
   *  the import register while a transaction runs is registered on first
   *  use. */
  private importRegistered = false;

  constructor(private readonly host: ConnectorEnergyHost) {}

  /** Whether the import register integrates the reported power
   *  (`meter.energyFromPower`) instead of following the meter strategy. */
  energyFromPower(): boolean {
    return this.host.meterRealism()?.energyFromPower === true;
  }

  /** The meter strategy's tick: it writes the register, except under
   *  `meter.energyFromPower`, where the integral does and the tick only paces
   *  the samples. */
  deliverTick(value: number): void {
    if (this.energyFromPower()) this.integrateImport();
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

  /** Starts the import integral at `now` (a transaction begins or is
   *  restored): from there every second and on every register read. */
  startImportIntegration(): void {
    this.stopImportIntegration();
    if (!this.energyFromPower()) return;
    this.importTickedAt = this.host.now();
    const timers = this.host.timers();
    const name = this.host.importTimerName();
    if (!this.importRegistered) {
      this.importRegistered = true;
      timers.register(name, () => this.integrateImport());
    }
    timers.armEvery(name, IMPORT_TICK_MS);
  }

  /** Where the integral is; `undefined` when none runs. */
  importProgress(): MeteringProgress | undefined {
    return this.importTickedAt === null
      ? undefined
      : { integratedAt: this.importTickedAt, carryWh: this.importCarryWh };
  }

  /**
   * Go on with an integral another instance of the station had started. The
   * time since then counts when it is less than a tick, that is, when the
   * station goes on where it was; a station that was away longer delivered
   * nothing meanwhile, and one behind that instant has nothing to add.
   */
  resumeImportIntegration({ integratedAt, carryWh }: MeteringProgress): void {
    if (this.importTickedAt === null) return;
    this.importCarryWh = carryWh;
    const away = this.importTickedAt - integratedAt;
    if (away >= 0 && away < IMPORT_TICK_MS) this.importTickedAt = integratedAt;
  }

  stopImportIntegration(): void {
    this.host.timers().cancel(this.host.importTimerName());
    this.importTickedAt = null;
    this.importCarryWh = 0;
  }

  /**
   * `meter.energyFromPower`: adds the energy of the power the samples report
   * since the previous call, `acceptedW × Δt`, to the import register. The
   * power is the operating point resolved now, the same record a sample of
   * this instant reads, so `Power.Active.Import` and the register cannot
   * disagree; callers integrate often enough (a 1 s timer, every register
   * read, every status change) that the power is constant over a span. The
   * fraction below a watt-hour is carried, as the meter strategy does (#301).
   * A no-op when the option is off or no transaction runs.
   */
  integrateImport(): void {
    if (!this.energyFromPower() || !this.host.transaction()) return;
    const now = this.host.now();
    const since = this.importTickedAt;
    // A transaction attached without a start (restored state, the option
    // set mid-session) integrates from its first read.
    if (since === null) {
      this.startImportIntegration();
      return;
    }
    if (now <= since) return;
    // Set before the register is written: a listener reading the register
    // again integrates an empty span instead of recursing.
    this.importTickedAt = now;
    const watts = this.host.operatingPoint().acceptedW;
    if (!(watts > 0)) return;
    const raw =
      this.host.meterValueWh() +
      this.importCarryWh +
      (watts * (now - since)) / 3_600_000;
    const published = Math.round(raw);
    this.importCarryWh = raw - published;
    if (published !== this.host.meterValueWh()) {
      this.applyDeliveredRegister(published);
    }
  }

  /** Integrate the export power since the previous tick. Called at the start
   *  of every register tick; a no-op without a discharge term. */
  integrateExport(): void {
    const realism = this.host.meterRealism();
    if (!realism?.export && !realism?.bidirectional) return;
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
    // Mirror the new meter value into SoC when the UI has flipped Sync on.
    // We do it here (not just in UI handlers) so the scenario's auto-meter
    // scheduler and any other domain caller also drive SoC. capacity=0 means
    // we have no way to convert — leave SoC untouched in that case.
    if (this.host.socMeterSyncEnabled()) {
      const derived = this.socFromMeterValue(meterValueWh);
      if (derived !== null && this.host.socPercent() !== derived) {
        this.host.setSocPercent(derived);
        this.host.setSocAwaitsNextTransaction(false);
        this.host.emit("socChange", { soc: derived });
      }
    }
    this.checkAutoStop();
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
