// `chargerCapabilities.faults`: a scripted list of faults a station applies at
// its transport edge, the declarative counterpart of the scenario `rawFrame`
// and `stationReboot` nodes. A fault names what it waits for (`when`), what it
// does (`do`) and how often. The list is tried in order; a frame is changed by
// the first frame fault that fires for it.
import {
  deepPartialMatch,
  partialMatchProblem,
} from "../../shared/deepPartialMatch";
import { redactSensitiveText } from "../../shared/redaction";
import type { SimClock } from "../../shared/clock";
import type { StationTimers } from "../services/StationTimers";
import type { ChargePointSocket } from "../transport/ChargePointSocket";

export type WireFaultAction =
  | "malformedJson"
  | "truncateFrame"
  | "silence"
  | "reboot"
  | "dropConnection"
  | "noReconnect";

export interface WireFault {
  readonly when: {
    /** `reply:<Action>` (the station's answer to that CSMS CALL),
     *  `sent:<Action>` (a CALL the station sends) or `dropped` (the
     *  connection closed). */
    readonly on: string;
    /** The n-th match fires (1-based, default 1). */
    readonly nth?: number;
    /** Partial match on the payload of the frame (objects as a subset; a
     *  value may be a `$match` matcher as in a behavior's `onCall.match`). */
    readonly match?: Record<string, unknown>;
  };
  readonly do: WireFaultAction;
  /** Fire on every match from `nth` on, not once. */
  readonly every?: boolean;
  /** `reboot`, `dropConnection`, `noReconnect`: delay of the effect (default 0). */
  readonly afterMs?: number;
  /** `silence`: no frame leaves for this long (required). `dropConnection`:
   *  how long the station waits before it reconnects. */
  readonly forMs?: number;
}

/** A fault list that cannot be applied to this station. */
export class WireFaultsError extends Error {
  constructor(message: string) {
    super(`chargerCapabilities.faults: ${message}`);
    this.name = "WireFaultsError";
  }
}

const FRAME_ACTIONS: ReadonlySet<string> = new Set([
  "malformedJson",
  "truncateFrame",
  "silence",
]);
const CONNECTION_ACTIONS: ReadonlySet<string> = new Set([
  "reboot",
  "dropConnection",
  "noReconnect",
]);
/** Most faults a list holds. */
const MAX_FAULTS = 100;
/** Longest delay or silence a fault may ask for (one day). */
const MAX_MS = 86_400_000;
const TRIGGER = /^(reply|sent):([A-Za-z][A-Za-z0-9]{0,63})$/;

/** Why `faults` is malformed, or `null`: what is known without the station. */
export function wireFaultsProblem(faults: unknown): string | null {
  if (!Array.isArray(faults)) return "faults must be an array";
  if (faults.length > MAX_FAULTS) {
    return `faults holds at most ${MAX_FAULTS} entries`;
  }
  for (const [i, fault] of faults.entries()) {
    const problem = faultProblem(fault);
    if (problem !== null) return `faults[${i}]: ${problem}`;
  }
  return null;
}

function faultProblem(fault: unknown): string | null {
  if (typeof fault !== "object" || fault === null || Array.isArray(fault)) {
    return "must be an object";
  }
  const f = fault as Record<string, unknown>;
  const stray = Object.keys(f).find(
    (k) => !["when", "do", "every", "afterMs", "forMs"].includes(k),
  );
  if (stray !== undefined) return `${stray} is not a field`;
  const when = f.when;
  if (typeof when !== "object" || when === null || Array.isArray(when)) {
    return "when must be an object";
  }
  const w = when as Record<string, unknown>;
  const strayWhen = Object.keys(w).find(
    (k) => !["on", "nth", "match"].includes(k),
  );
  if (strayWhen !== undefined) return `when.${strayWhen} is not a field`;
  const on = w.on;
  const frameTrigger = typeof on === "string" && TRIGGER.test(on);
  if (!frameTrigger && on !== "dropped") {
    return 'when.on must be "reply:<Action>", "sent:<Action>" or "dropped"';
  }
  if (
    w.nth !== undefined &&
    (typeof w.nth !== "number" || !Number.isInteger(w.nth) || w.nth < 1)
  ) {
    return "when.nth must be an integer of at least 1";
  }
  if (w.match !== undefined) {
    if (!frameTrigger) return "when.match applies to reply and sent triggers";
    if (
      typeof w.match !== "object" ||
      w.match === null ||
      Array.isArray(w.match)
    ) {
      return "when.match must be an object";
    }
    const matchProblem = partialMatchProblem(w.match);
    if (matchProblem !== null) return `when.${matchProblem}`;
  }
  const action = f.do;
  if (typeof action !== "string") return "do must be a string";
  if (!FRAME_ACTIONS.has(action) && !CONNECTION_ACTIONS.has(action)) {
    return `do ${action} is not one of ${[...FRAME_ACTIONS, ...CONNECTION_ACTIONS].join(", ")}`;
  }
  if (FRAME_ACTIONS.has(action) && !frameTrigger) {
    return `${action} changes a frame, so when.on must be a reply or sent trigger`;
  }
  if (f.every !== undefined && typeof f.every !== "boolean") {
    return "every must be a boolean";
  }
  for (const name of ["afterMs", "forMs"] as const) {
    const n = f[name];
    if (n === undefined) continue;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_MS) {
      return `${name} must be an integer from 0 to ${MAX_MS}`;
    }
  }
  if (f.afterMs !== undefined && !CONNECTION_ACTIONS.has(action)) {
    return "afterMs applies to reboot, dropConnection and noReconnect";
  }
  if (
    f.forMs !== undefined &&
    action !== "silence" &&
    action !== "dropConnection"
  ) {
    return "forMs applies to silence and dropConnection";
  }
  if (action === "silence" && (typeof f.forMs !== "number" || f.forMs < 1)) {
    return "silence needs forMs of at least 1";
  }
  if (action === "dropConnection" && w.on === "dropped") {
    return "dropConnection does not apply to a dropped trigger";
  }
  return null;
}

/** What the faults need of the station. */
export interface WireFaultsHost {
  readonly socket: ChargePointSocket;
  readonly clock: SimClock;
  readonly timers: StationTimers;
  /** `LocalReset`: close, reconnect, boot again. */
  readonly reboot: () => void;
  readonly disconnect: () => void;
  readonly log: (message: string) => void;
}

type FrameDecision = string | null;

/** Applies a fault list to the frames of one station. */
export class WireFaults {
  private readonly matches: number[];
  private readonly requestActions = new Map<string, string>();
  private silentUntil = 0;
  /** Effects waiting for their delay, by the key of the timer that runs them. */
  private readonly effects = new Map<string, () => void>();
  private seq = 0;

  constructor(
    private readonly faults: readonly WireFault[],
    private readonly host: WireFaultsHost,
  ) {
    this.matches = faults.map(() => 0);
    host.timers.register("wireFault", (key) => {
      const effect = this.effects.get(key);
      this.effects.delete(key);
      effect?.();
    });
  }

  /** Hooks the socket: frames are seen as they leave and as they arrive. */
  install(): void {
    const { socket } = this.host;
    socket.setFrameFault((raw) => this.outgoing(raw));
    socket.observers.on("frameReceived", ({ raw }) => this.incoming(raw));
    socket.observers.on("closed", ({ cause }) => {
      if (cause === "disposed" || cause === "manual") return;
      this.requestActions.clear();
      this.fire("dropped", undefined);
    });
  }

  private incoming(raw: string): void {
    const frame = parseFrame(raw);
    if (frame?.[0] !== 2 || typeof frame[1] !== "string") return;
    if (typeof frame[2] === "string") {
      if (this.requestActions.size >= 256) {
        const oldest = this.requestActions.keys().next();
        if (oldest.done !== true) this.requestActions.delete(oldest.value);
      }
      this.requestActions.set(frame[1], frame[2]);
    }
  }

  private outgoing(raw: string): FrameDecision {
    if (this.host.clock.now() < this.silentUntil) {
      this.host.log(`fault: silence swallowed ${describeFrame(raw)}`);
      return null;
    }
    const frame = parseFrame(raw);
    if (frame === null) return raw;
    let name: string | undefined;
    let payload: unknown;
    if (frame[0] === 2 && typeof frame[2] === "string") {
      name = `sent:${frame[2]}`;
      payload = frame[3];
    } else if (frame[0] === 3 || frame[0] === 4) {
      const action = this.requestActions.get(String(frame[1]));
      this.requestActions.delete(String(frame[1]));
      if (action !== undefined) {
        name = `reply:${action}`;
        payload = frame[0] === 3 ? frame[2] : undefined;
      }
    }
    if (name === undefined) return raw;
    let out = raw;
    for (const fault of this.fired(name, payload)) {
      if (fault.do === "malformedJson") {
        if (out === raw) out = `${raw.slice(0, -1)}}`;
      } else if (fault.do === "truncateFrame") {
        if (out === raw) out = raw.slice(0, Math.max(1, raw.length >> 1));
      } else if (fault.do === "silence") {
        this.silentUntil = this.host.clock.now() + (fault.forMs ?? 0);
        this.host.log(`fault: silence for ${fault.forMs} ms after ${name}`);
      } else {
        this.act(fault, name);
      }
    }
    if (out !== raw) {
      this.host.log(
        `fault: ${name} went out altered; original ${describeFrame(raw)}, sent ${describeFrame(out)}`,
      );
    }
    return out;
  }

  private fire(name: string, payload: unknown): void {
    for (const fault of this.fired(name, payload)) this.act(fault, name);
  }

  /** The faults that fire for this event, in list order. */
  private fired(name: string, payload: unknown): WireFault[] {
    const out: WireFault[] = [];
    this.faults.forEach((fault, i) => {
      if (fault.when.on !== name) return;
      if (
        fault.when.match !== undefined &&
        !deepPartialMatch(fault.when.match, payload, { matchers: true })
      ) {
        return;
      }
      const count = (this.matches[i] += 1);
      const nth = fault.when.nth ?? 1;
      if (fault.every === true ? count >= nth : count === nth) out.push(fault);
    });
    return out;
  }

  private act(fault: WireFault, trigger: string): void {
    const { host } = this;
    const run = (): void => {
      host.log(`fault: ${fault.do} after ${trigger}`);
      if (fault.do === "reboot") host.reboot();
      else if (fault.do === "dropConnection") {
        host.socket.simulateConnectionLoss(fault.forMs ?? 0);
      } else if (fault.do === "noReconnect") host.disconnect();
    };
    if (fault.do === "malformedJson" || fault.do === "truncateFrame") return;
    if (fault.do === "silence") return;
    const key = String((this.seq += 1));
    this.effects.set(key, run);
    host.timers.arm(`wireFault:${key}`, fault.afterMs ?? 0);
  }
}

/** A frame for a log line: redacted first, then cut short, so a cut never
 *  falls inside a secret it no longer shows. */
export function describeFrame(raw: string): string {
  const safe = redactSensitiveText(raw);
  return safe.length > 200 ? `${safe.slice(0, 200)}...` : safe;
}

function parseFrame(raw: string): unknown[] | null {
  try {
    const frame: unknown = JSON.parse(raw);
    return Array.isArray(frame) ? frame : null;
  } catch {
    return null;
  }
}
