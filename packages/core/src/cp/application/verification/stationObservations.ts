/**
 * What a scenario run observed of the station besides its OCPP frames
 * (schema 1.14): connection and power events, and, when a
 * `station_state` assertion asks for them, samples of the bound connector.
 * The `station_state`, `message_interval` and `recovery_time` assertions read
 * them next to the transcript.
 *
 * Time base. Every time here is in the time base of the transcript frames
 * (`frameTimeMs`): the station clock when it is a virtual clock, else the wall
 * clock. `timeScale` turns a difference into station-clock milliseconds: it is
 * the `--time-scale` factor of a scaled clock, else 1.
 */

import type { ChargePoint } from "../../domain/charge-point/ChargePoint";
import type { Connector } from "../../domain/connector/Connector";
import {
  realClock,
  ScaledClock,
  clockOf,
  type SimClock,
  type TimerHandle,
} from "../../shared/clock";
import type {
  AssertionSpec,
  StationEventKind,
} from "../scenario/ScenarioTypes";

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

/** One reading of the bound connector, as its operating point reports it. */
export interface StationSample {
  t: number;
  status: string;
  acceptedW: number;
  offeredW: number;
  currentA: number;
  offeredCurrentA: number;
  /** The CSMS schedule limit in W; `null` when uncapped. */
  scheduleLimitW: number | null;
  /** The tightest of the schedule limit and the charger cap; `null` when none. */
  boundW: number | null;
  soc: number | null;
  activePhases: number;
  limitedBy: string;
  /** The connector's energy register in Wh. */
  energyWh: number;
}

export interface RunObservations {
  /** When the observation started (the run's start). */
  startedAt: number;
  /** When it ended (the run's end). */
  endedAt: number;
  /** Multiply a time difference by this to get station-clock ms. */
  timeScale: number;
  events: StationEvent[];
  /** Absent or `null` when the run took no samples (no `station_state`
   *  assertion). */
  samples?: StationSample[] | null;
  /** Set when the sample cap was reached: no sample after this time. */
  samplesTruncatedAt?: number;
}

/** Station-clock ms between two periodic samples. */
export const STATION_SAMPLE_INTERVAL_MS = 1000;
/** Samples kept per run; the rest of the run is "not evaluated". */
export const STATION_SAMPLE_CAP = 100_000;

const CONNECTOR_EVENTS = [
  "statusChange",
  "transactionChange",
  "meterValueChange",
  "socChange",
  "scheduleLimitChange",
  "chargingProfileChange",
  "chargingProfilesChange",
  "evSettingsChange",
  "availabilityChange",
] as const;

/** Whether a run must sample the connector for these assertions. */
export function needsStationSamples(
  specs: readonly AssertionSpec[] | undefined,
): boolean {
  return (specs ?? []).some((s) => s.type === "station_state");
}

const finiteOrNull = (v: number): number | null =>
  Number.isFinite(v) ? v : null;

/** Reads one sample of `connector` now. */
export function sampleConnector(
  connector: Connector,
  t: number,
): StationSample {
  const point = connector.operatingPoint();
  return {
    t,
    status: String(connector.status),
    acceptedW: point.acceptedW,
    offeredW: point.offeredW,
    currentA: point.currentA,
    offeredCurrentA: point.offeredCurrentA,
    scheduleLimitW: finiteOrNull(point.scheduleLimitW),
    boundW: finiteOrNull(point.boundW),
    soc: point.soc,
    activePhases: point.activePhases,
    limitedBy: point.limitedBy,
    energyWh: connector.meterValue,
  };
}

/**
 * Records the events of one run: every connection (`connected`), a connection
 * after a disconnect seen in this run (`reconnected`, recorded right after its
 * `connected`), `disconnected`, `power_lost` and `power_restored`; and, with a
 * `connector` and `sample`, the samples of that connector.
 * Samples are taken at the start, on every connector event that can change a
 * sampled quantity, every {@link STATION_SAMPLE_INTERVAL_MS} of station clock,
 * and at the end.
 */
export class StationObserver {
  private readonly clock: SimClock;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly events: StationEvent[] = [];
  private readonly samples: StationSample[] | null;
  private interval: TimerHandle | null = null;
  private startedAt = 0;
  private truncatedAt: number | undefined;
  private disconnectedSeen = false;
  private stopped = false;

  /** `frameCount`: the number of transcript frames captured so far, to
   *  place each event in the transcript (see {@link StationEvent.seq});
   *  `connector` and `sample`: sample that connector's state for
   *  `station_state`. */
  constructor(
    private readonly chargePoint: ChargePoint,
    private readonly frameCount?: () => number,
    private readonly connector?: Connector,
    sample = false,
  ) {
    this.clock = clockOf(chargePoint);
    this.samples = sample && connector ? [] : null;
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
    if (events) {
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
    const connector = this.connector;
    if (this.samples && connector) {
      this.take();
      for (const name of CONNECTOR_EVENTS) {
        this.unsubscribe.push(connector.events.on(name, () => this.take()));
      }
      this.interval = this.clock.setInterval(
        () => this.take(),
        STATION_SAMPLE_INTERVAL_MS,
      );
    }
  }

  private note(kind: StationEventKind): void {
    const seq = this.frameCount?.();
    this.events.push({
      kind,
      t: this.now(),
      ...(seq !== undefined ? { seq } : {}),
    });
  }

  private take(): void {
    const samples = this.samples;
    const connector = this.connector;
    if (!samples || !connector || this.stopped) return;
    if (this.truncatedAt !== undefined) return;
    const t = this.now();
    if (samples.length >= STATION_SAMPLE_CAP) {
      this.truncatedAt = t;
      return;
    }
    try {
      samples.push(sampleConnector(connector, t));
    } catch {
      // A disposed connector reads nothing; the run's end says what is known.
    }
  }

  /** Detach everything. Safe to call more than once. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const off of this.unsubscribe.splice(0)) off();
    if (this.interval !== null) {
      this.clock.clearInterval(this.interval);
      this.interval = null;
    }
  }

  /** Take the last sample (when sampling), detach and return what was
   *  observed. */
  finish(): RunObservations {
    this.take();
    const endedAt = this.now();
    this.stop();
    return {
      startedAt: this.startedAt,
      endedAt,
      timeScale: this.timeScale,
      events: this.events,
      samples: this.samples,
      ...(this.truncatedAt !== undefined
        ? { samplesTruncatedAt: this.truncatedAt }
        : {}),
    };
  }
}
