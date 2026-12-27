import type { ClockInfo } from "@ocpp-cp-simulator/contracts/index";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";

/** How often a moving clock is read again; a stepped clock changes only on an advance. */
const POLL_MS = 2000;

/**
 * The clock the stations of one daemon stamp their times with, as the console
 * knows it: the browser's own on the platform clock and in local mode, else
 * the daemon's simulated clock (`clock.get`, docs/concepts/simulated-time.md).
 * One reader per service, whatever the number of components that show a time;
 * it reads again every {@link POLL_MS} only while the clock is not the
 * platform's and somebody watches.
 */
export class StationClock {
  private info: ClockInfo | null = null;
  /** `Date.now()` when {@link info} came in: a scaled clock runs on from it. */
  private receivedAt = 0;
  private readonly watchers = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading: Promise<void> | null = null;
  /** Whether the kind of clock is known: until then {@link now} is a guess. */
  known: boolean;

  constructor(private readonly service: Pick<ChargePointService, "getClock">) {
    // Local mode: the stations run in this tab, on its clock.
    this.known = service.getClock === undefined;
  }

  /** The daemon's answer while its clock is a simulated one, else null. */
  current = (): ClockInfo | null => this.info;

  /** The stations' time now, in epoch ms. */
  now(): number {
    const { info } = this;
    if (!info) return Date.now();
    const at = Date.parse(info.now);
    if (info.kind === "stepped") return at;
    return at + (Date.now() - this.receivedAt) * info.scale;
  }

  /** An event was stamped `at`: a stepped clock has reached at least that. */
  reached(at: number): void {
    const { info } = this;
    if (info?.kind !== "stepped" || at <= Date.parse(info.now)) return;
    this.info = { ...info, now: new Date(at).toISOString() };
  }

  /** Resolves once the kind of clock is known (or the daemon would not say). */
  ready(): Promise<void> {
    return this.known ? Promise.resolve() : this.read();
  }

  watch = (onChange: () => void): (() => void) => {
    this.watchers.add(onChange);
    if (this.watchers.size === 1) void this.read();
    return () => {
      this.watchers.delete(onChange);
      if (this.watchers.size === 0) clearTimeout(this.timer);
    };
  };

  private read(): Promise<void> {
    this.reading ??= this.readOnce().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  private async readOnce(): Promise<void> {
    clearTimeout(this.timer);
    let again: number | null = null;
    try {
      const value = (await this.service.getClock?.()) ?? null;
      const simulated = value !== null && value.kind !== "real";
      const before = this.info;
      this.receivedAt = Date.now();
      this.info = simulated ? value : null;
      if (simulated) again = POLL_MS;
      this.known = true;
      if (before !== this.info) this.watchers.forEach((notify) => notify());
    } catch {
      // A daemon that does not answer: keep what was known, ask less often.
      again = POLL_MS * 5;
      this.known = true;
    }
    if (again !== null && this.watchers.size > 0) {
      this.timer = setTimeout(() => void this.read(), again);
    }
  }
}

const clocks = new WeakMap<object, StationClock>();

/** The one {@link StationClock} of a service. */
export function stationClockOf(
  service: Pick<ChargePointService, "getClock">,
): StationClock {
  let clock = clocks.get(service);
  if (!clock) {
    clock = new StationClock(service);
    clocks.set(service, clock);
  }
  return clock;
}
