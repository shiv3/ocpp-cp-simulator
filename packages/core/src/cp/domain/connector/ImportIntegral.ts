import type { StationTimers } from "../services/StationTimers";
import type { DeliveryPlan, SessionEnergy } from "./DeliveryPlan";

/** The register is computed on this grid (ms), from the start of the session. */
export const IMPORT_TICK_MS = 1000;
const MS_PER_HOUR = 3_600_000;

/** The first instant after `now` on the grid of one second that `second` is
 *  on. */
export function secondAfter(second: number, now: number): number {
  const passed = Math.floor((now - second) / IMPORT_TICK_MS);
  return second + (passed + 1) * IMPORT_TICK_MS;
}

/** One session of the register running by itself. */
export interface RegisterRun {
  readonly id: number;
  readonly startedAt: number;
  /** Whether what was due at `startedAt` already had its turn then. */
  readonly startedLast: boolean;
}

/** How far the register has integrated the power, as a snapshot carries it. */
export interface MeteringProgress {
  /** The instant the register was last integrated to (epoch ms). */
  readonly integratedAt: number;
  /** What is above (or below) the whole watt-hours it shows. */
  readonly carryWh: number;
}

/** What the integral needs from the energy bookkeeping of the connector. */
export interface ImportIntegralHost {
  now(): number;
  /** Whether a timer that is due now and was armed at `armedAt` has had its
   *  turn (`SimClock.hasPassed`). */
  hasPassed(armedAt: number): boolean;
  /** A transaction is there, and one of the registers follows the power. */
  integrating(): boolean;
  energy(): SessionEnergy;
  planAt(at: number): DeliveryPlan;
  /** Somebody listens to every single change of the register or the SoC. */
  followed(): boolean;
  /** The register value something has to happen at (the target SoC of the
   *  auto-stop, the allowance of an unaccepted id), `Infinity` for none. */
  actsAtWh(): number;
  /** Write the register with everything that follows from it. */
  deliver(registerWh: number): void;
  /** Write the register and the SoC it gives, and tell nobody. */
  move(registerWh: number): void;
  /** Add energy the connector gave back to the export register. */
  giveBack(wh: number): void;
  /** {@link move} or {@link giveBack} was called, once or more. */
  moved(): void;
  /** The timer of the second that ends at `at` fires: whoever comes before it
   *  takes its turn. */
  beforeSecond(at: number): void;
  /** A session began to be integrated. */
  started(): void;
  timers(): StationTimers;
  timerName(): string;
}

/**
 * `meter.energyFromPower`: the import register as the integral of the power
 * the samples report, computed once a second on the grid that starts with the
 * session. The export register of a V2X session is the integral of the export
 * power on the same seconds, with and without `energyFromPower`.
 *
 * The seconds are not computed when they pass but when somebody asks: a read
 * of the register, a change of anything the power depends on, a listener. The
 * calculation is the same one, second by second with its rounding, over the
 * inputs that held then ({@link DeliveryPlan}), so when it is asked for does
 * not show in the result. A timer runs only up to the next second at which
 * something can happen that nobody asks for: the inputs change by themselves,
 * or the register reaches a value the station acts on. While somebody follows
 * every change, that is every second.
 *
 * The owner calls {@link beforeChange} before, or first thing after, an input
 * changes and {@link afterChange} once the change is complete.
 */
export class ImportIntegral {
  /** The instant the register was last integrated to; `null` outside a
   *  transaction. */
  private integratedTo: number | null = null;
  /** The last second of the grid that was computed. */
  private tickedTo = 0;
  /** The fraction of a watt-hour the last integration could not publish in
   *  the integer register, carried to the next one. */
  private carryWh = 0;
  private plan: DeliveryPlan | null = null;
  /** What the timer is set to, and the second it is for. */
  private armedFor: number | null = null;
  private dueTick = 0;
  private registered = false;
  private computing = false;
  /** Energy moved since the last {@link ImportIntegralHost.moved}, and nobody
   *  was told. */
  private unannounced = false;
  /** Whether the second that ends at `at` is over; see {@link inTurn}. */
  private turn: { readonly at: number; readonly over: boolean } | null = null;
  /** The instant a restored session went on; see {@link hadTurn}. */
  private resumedAt = -Infinity;
  private lastRun: RegisterRun = { id: 0, startedAt: 0, startedLast: true };

  constructor(private readonly host: ImportIntegralHost) {}

  /** Whether a session is being integrated. */
  get running(): boolean {
    return this.integratedTo !== null;
  }

  /** The session being integrated, `null` for none. */
  get run(): RegisterRun | null {
    return this.running ? this.lastRun : null;
  }

  /** Starts at now: a transaction begins or is restored. */
  start(): void {
    this.stop();
    if (!this.host.integrating()) return;
    this.integratedTo = this.host.now();
    this.tickedTo = this.integratedTo;
    this.lastRun = {
      id: this.lastRun.id + 1,
      startedAt: this.integratedTo,
      startedLast: this.host.hasPassed(this.integratedTo - IMPORT_TICK_MS),
    };
    this.arm();
    this.host.started();
  }

  /** Where the integral is; `undefined` when none runs. */
  progress(): MeteringProgress | undefined {
    this.catchUp();
    return this.integratedTo === null
      ? undefined
      : { integratedAt: this.integratedTo, carryWh: this.carryWh };
  }

  /** The end of the second that runs now; `undefined` outside a session. */
  nextSecond(): number | undefined {
    this.catchUp();
    return this.running ? this.tickedTo + IMPORT_TICK_MS : undefined;
  }

  /**
   * Go on with an integral another instance of the station had started. The
   * time since then counts when it is less than a second, that is, when the
   * station goes on where it was; a station that was away longer delivered
   * nothing meanwhile, and one behind that instant has nothing to add.
   *
   * `second` is the end of a second of that instance: the grid goes on from it.
   */
  resume({ integratedAt, carryWh }: MeteringProgress, second?: number): void {
    if (this.integratedTo === null) return;
    const now = this.host.now();
    this.carryWh = carryWh;
    const away = this.integratedTo - integratedAt;
    if (away >= 0 && away < IMPORT_TICK_MS) this.integratedTo = integratedAt;
    if (second !== undefined) {
      this.tickedTo = secondAfter(second, now) - IMPORT_TICK_MS;
      this.resumedAt = now;
    }
    this.plan = null;
    this.disarm();
    this.arm();
  }

  stop(): void {
    this.catchUp();
    this.disarm();
    this.integratedTo = null;
    this.carryWh = 0;
    this.resumedAt = -Infinity;
    this.plan = null;
  }

  /** The register is read: every second that passed, and the span from the
   *  last of them to now. */
  integrate(): void {
    if (!this.host.integrating()) return;
    // A transaction attached without a start (restored state, the option
    // set mid-session) integrates from its first read.
    if (this.integratedTo === null) {
      this.start();
      return;
    }
    this.compute(() => {
      this.runTicks();
      this.step(this.host.now());
    });
  }

  /** Compute every second that passed. */
  catchUp(): void {
    if (this.integratedTo === null) return;
    this.compute(() => this.runTicks());
  }

  beforeChange(): void {
    this.catchUp();
    this.plan = null;
  }

  afterChange(): void {
    if (this.integratedTo === null) return;
    this.plan = null;
    this.arm();
  }

  /**
   * Run `work` as something that has its turn at `at` after (`over`) or before
   * the second that ends then is computed.
   */
  inTurn(at: number, over: boolean, work: () => void): void {
    const outer = this.turn;
    this.turn = { at, over };
    try {
      work();
    } finally {
      this.turn = outer;
    }
  }

  /** The earliest instant the register can read `registerWh`: a bound, never
   *  too late. `Infinity` when it cannot get there as things are. */
  earliestAt(registerWh: number): number {
    if (this.integratedTo === null) return Infinity;
    const { until, ceilingW } = this.planFor(this.tickedTo);
    if (ceilingW === Infinity) return this.tickedTo + IMPORT_TICK_MS;
    // One watt-hour of margin holds the carry and the rounding.
    const gapWh = registerWh - this.host.energy().registerWh - 1;
    const ticks =
      ceilingW > 0
        ? Math.floor((gapWh * MS_PER_HOUR) / (ceilingW * IMPORT_TICK_MS))
        : Infinity;
    return Math.min(until, this.tickedTo + Math.max(1, ticks) * IMPORT_TICK_MS);
  }

  private compute(work: () => void): void {
    // Asked for from inside a step (the plan reads the vehicle, a listener
    // the register): the step that runs goes on with the seconds after it.
    if (this.computing) return;
    this.computing = true;
    try {
      work();
    } finally {
      this.computing = false;
    }
    if (!this.unannounced) return;
    this.unannounced = false;
    this.host.moved();
  }

  private runTicks(): void {
    const now = this.host.now();
    const over = this.turn?.at === now ? this.turn.over : this.hadTurn(now);
    this.runTicksTo(over ? now : now - 1);
  }

  /**
   * Whether the timer of the second that ends now would have fired: it was
   * armed one second ago. The first one after a restore was armed at the
   * restore, behind everything the station armed until then.
   */
  private hadTurn(now: number): boolean {
    return this.host.hasPassed(
      Math.max(now - IMPORT_TICK_MS, this.resumedAt + 1),
    );
  }

  private runTicksTo(limit: number): void {
    // Read again every time: writing the register can bring us back here.
    while (this.tickedTo + IMPORT_TICK_MS <= limit) {
      const next = this.tickedTo + IMPORT_TICK_MS;
      const { ceilingW, mayExport, until } = this.planFor(next);
      if (ceilingW === 0 && !mayExport) {
        // Nothing flows: all the seconds up to the next change are the same.
        const last = Math.min(limit, until - 1);
        const ticks = Math.floor((last - this.tickedTo) / IMPORT_TICK_MS);
        this.tickedTo += ticks * IMPORT_TICK_MS;
        this.integratedTo = Math.max(this.integratedTo ?? 0, this.tickedTo);
      } else {
        this.tickedTo = next;
        this.step(next);
      }
    }
  }

  /**
   * Adds the energy of the power at `at` since the previous step. The power is
   * the operating point of `at`, the same record a sample of that instant
   * reads, so `Power.Active.Import` and the register cannot disagree.
   */
  private step(at: number): void {
    const since = this.integratedTo;
    if (since === null || at <= since || !this.host.integrating()) return;
    // Set before the register is written: a listener reading the register
    // again integrates an empty span instead of recursing.
    this.integratedTo = at;
    const energy = this.host.energy();
    const plan = this.planFor(at);
    const exportW = plan.mayExport ? plan.exportW(energy) : 0;
    if (exportW > 0) {
      this.host.giveBack((exportW * (at - since)) / MS_PER_HOUR);
      this.unannounced = true;
      return;
    }
    const watts = plan.acceptedW(at, energy);
    if (!(watts > 0)) return;
    const raw =
      energy.registerWh + this.carryWh + (watts * (at - since)) / MS_PER_HOUR;
    const published = Math.round(raw);
    this.carryWh = raw - published;
    if (published === energy.registerWh) return;
    if (this.host.followed() || published >= this.host.actsAtWh()) {
      this.host.deliver(published);
    } else {
      this.host.move(published);
      this.unannounced = true;
    }
  }

  private planFor(at: number): DeliveryPlan {
    if (this.plan === null || at >= this.plan.until) {
      this.plan = this.host.planAt(at);
    }
    return this.plan;
  }

  /** Set the timer to the next second that has to be computed when it passes. */
  private arm(): void {
    if (this.integratedTo === null) return;
    const next = this.tickedTo + IMPORT_TICK_MS;
    const due = this.host.followed()
      ? next
      : Math.min(
          this.planFor(this.tickedTo).until,
          this.earliestAt(this.host.actsAtWh()),
        );
    if (due === Infinity) {
      this.disarm();
      return;
    }
    const ticks = Math.max(
      1,
      Math.ceil((due - this.tickedTo) / IMPORT_TICK_MS),
    );
    this.armFor(this.tickedTo + ticks * IMPORT_TICK_MS);
  }

  /** Up a second early for a second further away, so that the timer of `tick`
   *  is armed when a periodic one is and has the same place among the others. */
  private armFor(tick: number): void {
    this.dueTick = tick;
    const early = tick - IMPORT_TICK_MS;
    const at = early > this.host.now() ? early : tick;
    if (this.armedFor === at) return;
    const timers = this.host.timers();
    const name = this.host.timerName();
    if (!this.registered) {
      this.registered = true;
      timers.register(name, () => this.onTimer());
    }
    this.armedFor = at;
    timers.arm(name, Math.max(0, at - this.host.now()));
  }

  private disarm(): void {
    if (this.armedFor === null) return;
    this.armedFor = null;
    this.host.timers().cancel(this.host.timerName());
  }

  private onTimer(): void {
    const at = this.armedFor;
    this.armedFor = null;
    if (at !== null && at < this.dueTick) return this.armFor(this.dueTick);
    // Armed before the listeners run, as a periodic timer is, so that the next
    // second keeps its place among the timers they arm.
    if (at !== null && this.host.followed()) this.armFor(at + IMPORT_TICK_MS);
    if (at !== null) this.host.beforeSecond(at);
    this.compute(() => this.runTicksTo(this.host.now()));
    this.arm();
  }
}
