import type { Connector } from "../connector/Connector";
import type { VehicleDriverHooks } from "../connector/ConnectorVehicle";
import { secondAfter } from "../connector/ImportIntegral";
import type { StationTimers } from "../services/StationTimers";
import type { SimClock } from "../../shared/clock";
import { OCPPStatus } from "../types/OcppTypes";

/** How often a connector's vehicle behavior is looked at (ms). */
export const VEHICLE_BEHAVIOR_TICK_MS = 1000;

/** The deadline of the next look at the vehicle of a connector. */
export const vehicleTickOf = (connectorId: number | string): string =>
  `vehicleTick:${connectorId}`;
/** The deadline of a look that waits for the current event to end. */
export const vehicleSyncOf = (connectorId: number | string): string =>
  `vehicleSync:${connectorId}`;

/** What the driver asks the station to do; the station owns every protocol
 *  effect (#453 readiness operations, the transaction stop). */
export interface VehicleBehaviorPorts {
  /** `ChargePoint.evSetReady`: idempotent, throws without a cable. */
  setReady(connectorId: number, ready: boolean): void;
  /** End the running transaction because the vehicle asked to. */
  requestStop(connectorId: number): void;
}

/** The seconds the vehicle is looked at: whole ones since its behavior was
 *  set. */
interface Grid {
  readonly startedAt: number;
  /** Whether what was due at `startedAt` already had its turn then. */
  readonly startedLast: boolean;
  /** The register integration that was running then, if any. */
  readonly afterRun: number | null;
  /** After a restore: when, the register integration that went on with it, and
   *  whether the vehicle's seconds came before the ones of that. */
  readonly resumed?: {
    readonly at: number;
    readonly run: number | null;
    readonly first: boolean;
  };
}

/**
 * Applies a connector's vehicle behavior (#835) to the station: while the
 * connector's EV settings carry a `vehicleBehavior`, it reads the vehicle's
 * demand on a grid of one second and on every transaction change and calls the
 * existing readiness operation, so a vehicle that pauses or finishes shows up
 * as `SuspendedEV` (1.6 §4.9, 2.x `chargingState` `SuspendedEV`) through the
 * one code path a manual `evSetReady` takes. Its power request needs no
 * driver: the connector puts it into the operating point at every resolve.
 *
 * A second is skipped when looking would change nothing: the station already
 * shows what the vehicle wants, and neither the clock nor the energy can have
 * changed that yet (`Connector.vehicleSteadyUntil`). Whatever else can change
 * it wakes the driver for the next second of its grid.
 *
 * Both looks are deadlines of the station's timers, so a snapshot carries when
 * the next one is due and its place among the others.
 *
 * No timer runs for a connector without a behavior.
 */
export class VehicleBehaviorDriver implements VehicleDriverHooks {
  private readonly tick: string;
  private readonly pending: string;
  private grid: Grid | null = null;
  /** The second the timer is set to. */
  private dueAt = Infinity;
  private applying = false;
  private readonly off: Array<() => void> = [];

  constructor(
    private readonly connector: Connector,
    private readonly timers: StationTimers,
    private readonly clock: SimClock,
    private readonly ports: VehicleBehaviorPorts,
    private readonly connectorId: number,
  ) {
    this.tick = vehicleTickOf(connectorId);
    this.pending = vehicleSyncOf(connectorId);
    timers.register(this.tick, () => this.onTick(this.dueAt));
    timers.register(this.pending, () => this.sync());
    // Never inside the event: a station writes its status after emitting
    // `statusChange`, so a write made from the listener would reach the wire
    // before the change that caused it.
    const resync = () => this.schedule();
    this.off.push(
      connector.events.on("evSettingsChange", resync),
      connector.events.on("transactionChange", resync),
      connector.events.on("statusChange", resync),
      // Of a register that runs by itself it is known when it gets there.
      connector.events.on("energyMoved", () => {
        if (!connector.registerRun) this.wake();
      }),
    );
    connector.vehicleDriver = this;
    this.sync();
  }

  /** Apply the vehicle's demand once, as soon as the current event is over. */
  private schedule(): void {
    if (this.timers.isArmed(this.pending)) return;
    this.timers.arm(this.pending, 0);
  }

  /** Start or stop the grid to match whether a behavior is set, then apply
   *  the vehicle's demand once. For a caller outside an event. */
  sync(): void {
    if (this.connector.vehicleBehavior === null) {
      this.grid = null;
      this.disarm();
      return;
    }
    this.grid ??= {
      startedAt: this.clock.now(),
      startedLast: this.hadTurn(this.clock.now()),
      afterRun: this.connector.registerRun?.id ?? null,
    };
    this.apply();
    this.sleep(this.clock.now());
  }

  private onTick(at: number): void {
    this.dueAt = Infinity;
    this.connector.inRegisterTurn(at, !this.beforeRegister(), () => {
      this.apply();
      this.sleep(Math.max(at, this.clock.now()));
    });
  }

  private apply(): void {
    // A status change caused by this very call re-enters through the listener.
    if (this.applying) return;
    this.applying = true;
    try {
      this.connector.ensureVehicleSession();
      const snapshot = this.connector.vehicleSnapshot();
      if (!snapshot) return;
      this.ports.setReady(this.connectorId, snapshot.demand.readyToCharge);
      if (
        snapshot.demand.stopRequested &&
        this.connector.hasRunningTransaction
      ) {
        this.ports.requestStop(this.connectorId);
      }
    } finally {
      this.applying = false;
    }
  }

  /** Whether the station shows what the vehicle wants, so that applying it
   *  again does nothing. */
  private applied(): boolean {
    const { connector } = this;
    const demand = connector.vehicleSnapshot()?.demand;
    if (!demand) return true;
    const ready = demand.readyToCharge;
    if (
      connector.evConnection !==
      (ready ? "connected-ready" : "connected-not-ready")
    ) {
      return false;
    }
    if (!connector.hasRunningTransaction) return true;
    if (demand.stopRequested && !connector.transaction?.authorizationEnded) {
      return false;
    }
    return ready
      ? connector.status !== OCPPStatus.SuspendedEV ||
          !connector.energyOfferSuspended
      : connector.status !== OCPPStatus.Charging;
  }

  /** Set the timer to the next second that has to be looked at. */
  private sleep(now: number): void {
    if (this.grid === null) return;
    const next = this.secondAfter(now);
    if (!this.applied()) return this.armFor(next);
    const until = this.connector.vehicleSteadyUntil();
    if (until === Infinity) return this.disarm();
    // Up a second early, so that the timer of the second that matters is armed
    // when a periodic one is and has the same place among the others.
    const second = this.secondAfter(until - 1);
    this.armFor(Math.max(next, second - VEHICLE_BEHAVIOR_TICK_MS));
  }

  /** Something the demand depends on changed: look at the next second. */
  wake(): void {
    if (this.grid === null || this.applying) return;
    const now = this.clock.now();
    const isSecond =
      now !== this.grid.startedAt && this.secondAfter(now - 1) === now;
    const next = isSecond && !this.hadTurn(now) ? now : this.secondAfter(now);
    if (next < this.dueAt) this.armFor(next);
  }

  /** The register is about to compute the second that ends at `at`: where the
   *  vehicle's comes first, this is its turn. */
  beforeSecond(at: number): void {
    if (at !== this.dueAt || !this.beforeRegister()) return;
    this.disarm();
    this.onTick(at);
  }

  seconds(): { at: number; first: boolean } | undefined {
    if (this.grid === null) return undefined;
    return {
      at: this.secondAfter(this.clock.now()),
      first: this.beforeRegister(),
    };
  }

  resume(at: number, first: boolean, lookNow: boolean): void {
    if (this.connector.vehicleBehavior === null) return;
    const now = this.clock.now();
    this.grid = {
      // The second before the one that runs now.
      startedAt: secondAfter(at, now) - 2 * VEHICLE_BEHAVIOR_TICK_MS,
      startedLast: true,
      afterRun: null,
      resumed: { at: now, run: this.connector.registerRun?.id ?? null, first },
    };
    if (!lookNow) this.timers.cancel(this.pending);
    this.disarm();
    this.sleep(now);
  }

  /** The first second of the grid after `at`. */
  private secondAfter(at: number): number {
    return secondAfter(this.grid!.startedAt, at);
  }

  /** Whether a timer of one second that is due at `now` has fired. */
  private hadTurn(now: number): boolean {
    // The first one after a restore was armed at the restore, behind
    // everything the station armed until then (`ImportIntegral`).
    const resumedAt = this.grid?.resumed?.at ?? -Infinity;
    const armedAt = Math.max(now - VEHICLE_BEHAVIOR_TICK_MS, resumedAt + 1);
    return this.clock.hasPassed?.(armedAt) ?? true;
  }

  /**
   * Where the seconds of the vehicle and those of the register are the same,
   * whether the vehicle's comes first: two timers of one period keep the order
   * in which they were first armed.
   */
  private beforeRegister(): boolean {
    const run = this.connector.registerRun;
    if (!run || !this.grid) return false;
    const { startedAt, startedLast, afterRun, resumed } = this.grid;
    if (resumed?.run === run.id) return resumed.first;
    const together = startedAt === run.startedAt;
    return afterRun === run.id
      ? !together && !startedLast
      : together || run.startedLast;
  }

  private armFor(at: number): void {
    if (at === this.dueAt) return;
    this.disarm();
    this.dueAt = at;
    this.timers.arm(this.tick, Math.max(0, at - this.clock.now()));
  }

  private disarm(): void {
    this.timers.cancel(this.tick);
    this.dueAt = Infinity;
  }

  dispose(): void {
    this.timers.cancel(this.pending);
    this.grid = null;
    this.disarm();
    this.connector.vehicleDriver = null;
    for (const off of this.off) off();
    this.off.length = 0;
  }
}
