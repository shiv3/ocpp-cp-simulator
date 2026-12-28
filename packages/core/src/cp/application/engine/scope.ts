import type {
  CallBehavior,
  CallResultEvent,
} from "@ocpp-cp-simulator/contracts/behavior";
import type { TimerHandle } from "../../shared/clock";

/** Thrown into a behavior's waits when it is unloaded or its connection ends. */
export class BehaviorStopped extends Error {
  constructor(
    message = "The behavior was stopped",
    /** Tells the station of a rejection nobody handled (see `containBehaviorRejection`). */
    readonly report?: (message: string) => void,
  ) {
    super(message);
    this.name = "BehaviorStopped";
  }
}

/** A `ctx.until` whose time ran out. */
export class BehaviorTimeout extends Error {
  constructor(ms: number) {
    super(`Timed out after ${ms}ms`);
    this.name = "BehaviorTimeout";
  }
}

/**
 * A set of waits that is cancelled together. A behavior's `main` has one for
 * the life of the behavior; each CALL a behavior or a default behavior answers
 * has one that also ends when the connection does.
 */
export class Scope {
  /** `ctx.stopping`: the owner asked the work to wind down. */
  stopping = false;
  /** Waits reject: the work is cut off. A scope can be stopping a while before. */
  cancelled = false;
  /**
   * How many handlers, hooks, follow-ups or `main` runs of the owner are
   * between their start and their end. A wait that is cut off while one runs
   * rejects, which unwinds the awaiting code. With none running nobody awaits
   * the wait, only work the behavior left un-awaited: it is dropped quietly
   * (and reported through `onAbandoned`) instead of rejecting into the void.
   */
  activeRuns = 0;
  /** Told how many waits were dropped when the scope was cut off with no run active. */
  onAbandoned?: (waits: number) => void;
  /** Tells the station of a stop nobody handled. */
  report?: (message: string) => void;
  private readonly cancels = new Map<TimerHandle, (abandon: boolean) => void>();

  constructor(
    readonly behaviorId: string,
    public connectionBound: boolean,
  ) {}

  /**
   * With `connectionBound`: the work goes on when only the link drops, and
   * ends when the station itself goes down (a reboot, a power loss).
   */
  survivesLinkLoss = false;

  track(handle: TimerHandle, cancel: (abandon: boolean) => void): void {
    this.cancels.set(handle, cancel);
  }

  untrack(handle: TimerHandle): void {
    this.cancels.delete(handle);
  }

  /** Ask the work to finish (`ctx.stopping` turns true); its waits keep working. */
  requestStop(): void {
    this.stopping = true;
  }

  cancel(): void {
    this.stopping = true;
    this.cancelled = true;
    const abandon = this.activeRuns === 0;
    const waits = [...this.cancels.values()];
    for (const cancel of waits) cancel(abandon);
    this.cancels.clear();
    if (abandon && waits.length > 0) this.onAbandoned?.(waits.length);
  }

  /** Run `work` as one of the owner's runs: a cut-off wait rejects while it runs. */
  async run<T>(work: () => T | PromiseLike<T>): Promise<T> {
    this.activeRuns++;
    try {
      return await work();
    } finally {
      this.activeRuns--;
    }
  }
}

/**
 * Default behaviors whose follow-up stops when the station goes down (a reboot
 * or a power loss): the firmware status trains. A lost link ends one only when
 * its `onConnectionLoss` param says `stop`; by default the update goes on (no
 * rule of OCPP 1.6 §4.5, §5.19 or 2.x L01 ends an update with the connection).
 * The log and diagnostics uploads are not tied to the socket and go on.
 */
export const CONNECTION_BOUND_DEFAULTS: ReadonlySet<string> = new Set([
  "default.firmware",
  "default.signedFirmware",
]);

/** Per-CALL data a context needs. */
export interface CallEnv {
  readonly action: string;
  readonly mode: CallBehavior["mode"] | "default";
  /** Effects of default behaviors run through `ctx.defaultBehavior`. */
  readonly defaultEffects: Array<() => void>;
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

export function jsonCopy(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

/** The `callResult` hook event of an observed answer: copies, so a hook
 *  cannot change what the engine holds. */
export function callResultEvent(event: CallResultEvent): CallResultEvent {
  return {
    action: event.action,
    messageId: event.messageId,
    outcome: event.outcome,
    payload: jsonCopy(event.payload),
    request: jsonCopy(event.request),
  };
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
