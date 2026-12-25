/**
 * What a scenario run observed of the station besides its OCPP frames
 * (schema 1.14): connection and power events, and the time scale of
 * the run. The `message_interval` and `recovery_time` assertions read them
 * next to the transcript.
 *
 * Time base. Every time here is in the time base of the transcript frames
 * (`frameTimeMs`): the station clock when it is a virtual clock, else the wall
 * clock. `timeScale` turns a difference into station-clock milliseconds: it is
 * the `--time-scale` factor of a scaled clock, else 1.
 */

import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import {
  realClock,
  ScaledClock,
  clockOf,
  type SimClock,
} from "../../shared/clock";
import type { StationEventKind } from "../scenario/ScenarioTypes";

export interface StationEvent {
  kind: StationEventKind;
  /** Time in the transcript time base (see the module doc). */
  t: number;
  /**
   * How many transcript frames had been captured when the event was
   * recorded: frames from this index on came after it. Absent when the
   * observer was given no frame count.
   */
  seq?: number;
}

export interface RunObservations {
  /** When the observation started (the run's start). */
  startedAt: number;
  /** When it ended (the run's end). */
  endedAt: number;
  /** Multiply a time difference by this to get station-clock ms. */
  timeScale: number;
  events: StationEvent[];
}

/**
 * Records the station events of one run: every connection (`connected`), a
 * connection after a disconnect seen in this run (`reconnected`, recorded
 * right after its `connected`), `disconnected`, `power_lost` and
 * `power_restored`.
 */
export class StationObserver {
  private readonly clock: SimClock;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly events: StationEvent[] = [];
  private startedAt = 0;
  private disconnectedSeen = false;
  private stopped = false;

  /** `frameCount`: the number of transcript frames captured so far, to
   *  place each event in the transcript (see {@link StationEvent.seq}). */
  constructor(
    private readonly chargePoint: ChargePoint,
    private readonly frameCount?: () => number,
  ) {
    this.clock = clockOf(chargePoint);
  }

  /** Now, in the transcript time base. */
  private now(): number {
    // A scaled clock reads scaled time: the transcript stamps are wall time.
    return this.clock instanceof ScaledClock
      ? realClock.now()
      : this.clock.now();
  }

  private get timeScale(): number {
    return this.clock instanceof ScaledClock ? this.clock.scale : 1;
  }

  start(): void {
    this.startedAt = this.now();
    // A test double of the station may have no event emitter.
    const events = (this.chargePoint as Partial<ChargePoint>).events;
    if (!events) return;
    this.unsubscribe.push(
      events.on("connected", () => {
        this.note("connected");
        if (this.disconnectedSeen) this.note("reconnected");
      }),
      events.on("disconnected", () => {
        this.disconnectedSeen = true;
        this.note("disconnected");
      }),
      events.on("powerLost", () => this.note("power_lost")),
      events.on("powerRestored", () => this.note("power_restored")),
    );
  }

  private note(kind: StationEventKind): void {
    const seq = this.frameCount?.();
    this.events.push({
      kind,
      t: this.now(),
      ...(seq !== undefined ? { seq } : {}),
    });
  }

  /** Detach everything. Safe to call more than once. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const off of this.unsubscribe.splice(0)) off();
  }

  /** Detach and return what was observed. */
  finish(): RunObservations {
    const endedAt = this.now();
    this.stop();
    return {
      startedAt: this.startedAt,
      endedAt,
      timeScale: this.timeScale,
      events: this.events,
    };
  }
}
