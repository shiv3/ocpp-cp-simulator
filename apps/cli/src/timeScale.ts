import {
  realClock,
  ScaledClock,
  type SimClock,
} from "@ocpp-cp-simulator/core/cp/shared/clock";
import {
  createSteppedTime,
  type SteppedTime,
} from "@ocpp-cp-simulator/core/cp/infrastructure/time/steppedTime";
import type { ClockInfo } from "@ocpp-cp-simulator/contracts/index";

/**
 * `--time-scale <N>` and `--time-origin <ISO>` (process-wide): every charge
 * point this process builds runs on one clock N times faster than the wall
 * clock, starting at the given instant, so a scenario that waits minutes
 * finishes in minutes / N and two stations stamp the same moment with the same
 * time. 1 and no origin (the defaults) is the platform clock.
 *
 * Process-wide on purpose: the flags are read once at startup, before any
 * charge point exists, and a daemon's charge points all share the pace of the
 * run. They are not persisted with a charge point. `clock.set` on the control
 * plane moves the same clock afterwards ({@link retargetProcessClock}).
 */
export const MAX_TIME_SCALE = 10_000;

let processTimeScale = 1;
// One clock for the whole process, created when the scale is set: every charge
// point reads the same origin, so stations created at different moments agree
// on the time instead of differing by (creation gap x (scale - 1)).
let sharedClock: SimClock = realClock;
let sharedOrigin: number | null = null;

// `--time-mode stepped` (#1622): one stepped clock for the process.
let stepped: SteppedTime | null = null;
// How often each charge point id was built on this stepped clock.
let lives = new Map<string, number>();

/** Start the process on a stepped clock: time moves only on `clock.advance`. */
export function setProcessSteppedTime(originMs?: number): void {
  if (originMs !== undefined && !Number.isFinite(originMs)) {
    throw new RangeError(
      `time origin must be a finite epoch time in ms, got ${String(originMs)}`,
    );
  }
  stepped = createSteppedTime({ start: originMs ?? realClock.now() });
  lives = new Map();
  sharedClock = stepped.clock;
  sharedOrigin = stepped.now();
  processTimeScale = 1;
}

/** The stepped time of this process, or null when it is not in stepped mode. */
export function processSteppedTime(): SteppedTime | null {
  return stepped;
}

export function setProcessTimeScale(scale: number, originMs?: number): void {
  if (!Number.isFinite(scale) || scale <= 0 || scale > MAX_TIME_SCALE) {
    throw new RangeError(
      `time scale must be above 0 and at most ${MAX_TIME_SCALE}, got ${String(scale)}`,
    );
  }
  if (originMs !== undefined && !Number.isFinite(originMs)) {
    throw new RangeError(
      `time origin must be a finite epoch time in ms, got ${String(originMs)}`,
    );
  }
  stepped = null;
  processTimeScale = scale;
  if (scale === 1 && originMs === undefined) {
    sharedClock = realClock;
    sharedOrigin = null;
    return;
  }
  // The origin is what the clock is built with, read once: asking the clock
  // afterwards would add the wall time that passed times the scale.
  const origin = originMs ?? realClock.now();
  sharedClock = new ScaledClock(scale, realClock, origin);
  sharedOrigin = origin;
}

/** The `simulation` argument of a new charge point: the process clock when sped up, else none. */
export function processSimulationOptions(cpId?: string): {
  clock?: SimClock;
  seed?: string;
} {
  if (stepped) {
    // Seeded, so two runs from one origin draw the same ids and jitter; the
    // streams are per charge point, so the seed is shared. A charge point that
    // is built again under its id is still that station to the CSMS: it must
    // not repeat its transaction ids, so each further life has its own seed.
    const seed = `stepped:${sharedOrigin}`;
    if (cpId === undefined) return { clock: stepped.clock, seed };
    const before = lives.get(cpId) ?? 0;
    lives.set(cpId, before + 1);
    return {
      clock: stepped.clockFor(cpId),
      seed: before === 0 ? seed : `${seed}#${before}`,
    };
  }
  return sharedClock === realClock ? {} : { clock: processClock() };
}

/** The clock every charge point of this process reads (the platform clock at scale 1). */
export function processClock(): SimClock {
  return sharedClock;
}

/** What `clock.get` and `server.info` report. */
export function processClockInfo(): ClockInfo {
  const wall = realClock.now();
  const next = stepped?.nextDueAt();
  return {
    kind: stepped
      ? "stepped"
      : sharedClock instanceof ScaledClock
        ? "scaled"
        : "real",
    ...(stepped
      ? {
          nextDueAt:
            next === null || next === undefined
              ? null
              : new Date(next).toISOString(),
          pendingTimers: stepped.pendingTimers,
        }
      : {}),
    scale: processTimeScale,
    now: new Date(sharedClock.now()).toISOString(),
    wallNow: new Date(wall).toISOString(),
    origin: new Date(sharedOrigin ?? wall).toISOString(),
  };
}

/**
 * Change the pace or move the time of the shared clock, for every charge
 * point at once. Only a clock made by `--time-scale` / `--time-origin` can
 * change: the stations of a daemon on the platform clock hold the platform
 * clock itself.
 */
export function retargetProcessClock(change: {
  scale?: number;
  now?: number;
}): void {
  if (stepped) {
    throw new RangeError(
      "the clock is stepped (--time-mode stepped): it moves only on clock.advance",
    );
  }
  if (!(sharedClock instanceof ScaledClock)) {
    throw new RangeError(
      "the daemon runs on the platform clock; start it with --time-scale or --time-origin to be able to change the clock",
    );
  }
  if (
    change.scale !== undefined &&
    (!Number.isFinite(change.scale) ||
      change.scale <= 0 ||
      change.scale > MAX_TIME_SCALE)
  ) {
    throw new RangeError(
      `time scale must be above 0 and at most ${MAX_TIME_SCALE}, got ${String(change.scale)}`,
    );
  }
  sharedClock.retarget(change);
  if (change.scale !== undefined) processTimeScale = change.scale;
}
