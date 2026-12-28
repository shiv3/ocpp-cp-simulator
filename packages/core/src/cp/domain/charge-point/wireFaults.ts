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
import {
  applyFrameEdit,
  formatStationTime,
  frameEditProblem,
  resolveStationRefs,
} from "./frameEdit";
import type { StationTimers } from "../services/StationTimers";
import type { ChargePointSocket } from "../transport/ChargePointSocket";
import type { GenerationToken } from "../transport/networkSim";

export type WireFaultAction =
  | "malformedJson"
  | "truncateFrame"
  | "silence"
  | "rewrite"
  | "lose"
  | "delay"
  | "duplicate"
  | "sendBefore"
  | "sendAfter"
  | "suppress"
  | "hold"
  | "reorder"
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
  /** `rewrite`: payload fields to set, by path (`idTagInfo.status`); the value
   *  is any JSON. */
  readonly set?: Readonly<Record<string, unknown>>;
  /** `rewrite`: payload paths to remove. */
  readonly remove?: string[];
  /** `sendBefore` / `sendAfter`: a complete frame, as text or as a JSON array,
   *  sent just before or after the frame that fired the rule. */
  readonly frame?: string | unknown[];
  /** Names the rule: `release` lets the frames held by `hold` go out. */
  readonly id?: string;
  /** `suppress`: the CALLRESULT the station gets in place of the CSMS's; the
   *  station never sends the CALL and goes on as if it had been answered. */
  readonly answer?: Record<string, unknown>;
  /** `duplicate`: extra copies of the frame (default 1). */
  readonly copies?: number;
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
  "rewrite",
  "lose",
  "delay",
  "duplicate",
  "sendBefore",
  "sendAfter",
  "suppress",
  "hold",
  "reorder",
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
const RULE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Most frames held (hold, reorder) at once. */
const MAX_HELD = 100;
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
    (k) =>
      ![
        "when",
        "do",
        "every",
        "afterMs",
        "forMs",
        "set",
        "remove",
        "frame",
        "copies",
        "id",
        "answer",
      ].includes(k),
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
  if (action === "rewrite") {
    const problem = frameEditProblem(f.set, f.remove);
    if (problem !== null) return problem;
  } else if (f.set !== undefined || f.remove !== undefined) {
    return "set and remove apply to rewrite";
  }
  if (action === "sendBefore" || action === "sendAfter") {
    const frame = f.frame;
    const ok =
      (typeof frame === "string" && frame.length > 0 && frame.length < 65536) ||
      Array.isArray(frame);
    if (!ok) return `${action} needs frame (text or a JSON array)`;
  } else if (f.frame !== undefined) {
    return "frame applies to sendBefore and sendAfter";
  }
  if (f.id !== undefined && (typeof f.id !== "string" || !RULE_ID.test(f.id))) {
    return "id must be 1 to 64 letters, digits, - or _";
  }
  if (action === "suppress") {
    if (typeof w.on !== "string" || !w.on.startsWith("sent:")) {
      return "suppress applies to a sent trigger (a reply is lost with lose)";
    }
    if (
      typeof f.answer !== "object" ||
      f.answer === null ||
      Array.isArray(f.answer)
    ) {
      return "suppress needs answer: the CALLRESULT payload the station gets (an object)";
    }
  } else if (f.answer !== undefined) {
    return "answer applies to suppress";
  }
  if (action === "duplicate") {
    if (
      f.copies !== undefined &&
      (typeof f.copies !== "number" ||
        !Number.isInteger(f.copies) ||
        f.copies < 1 ||
        f.copies > 100)
    ) {
      return "copies must be an integer from 1 to 100";
    }
  } else if (f.copies !== undefined) {
    return "copies applies to duplicate";
  }
  if (action === "delay" && (typeof f.forMs !== "number" || f.forMs < 1)) {
    return "delay needs forMs of at least 1";
  }
  if (f.afterMs !== undefined && !CONNECTION_ACTIONS.has(action)) {
    return "afterMs applies to reboot, dropConnection and noReconnect";
  }
  if (
    f.forMs !== undefined &&
    action !== "silence" &&
    action !== "delay" &&
    action !== "hold" &&
    action !== "dropConnection"
  ) {
    return "forMs applies to silence, delay, hold and dropConnection";
  }
  if (action === "hold" && typeof f.forMs === "number" && f.forMs < 1) {
    return "hold forMs must be at least 1 (leave it out to hold until release)";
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
  /** Writes a frame as given (the raw-frame path of the socket). */
  readonly sendRaw: (raw: string, gen: GenerationToken) => void;
  /** The connection a frame leaves on now; a delayed frame keeps the one it
   *  was due on and is lost with it. */
  readonly generation: () => GenerationToken;
  /** A value of the station for a `$from` in a rule (`station.connector.1.idTag`);
   *  `undefined` when there is none. */
  readonly stationValue: (path: string) => unknown;
  readonly log: (message: string) => void;
}

type FrameDecision = string | null;

interface ArmedRule {
  readonly fault: WireFault;
  readonly owner: string;
  count: number;
}

interface HeldFrame {
  readonly rule: ArmedRule | null;
  readonly frame: string;
  readonly gen: GenerationToken;
}

/** The owner of the rules a station is made with. */
export const STATION_RULES = "station";

/** Applies a rule list to the frames of one station. */
export class WireFaults {
  private armed: ArmedRule[];
  private readonly requestActions = new Map<string, string>();
  private silentUntil = 0;
  /** Effects waiting for their delay, by the key of the timer that runs them. */
  private readonly effects = new Map<string, () => void>();
  private seq = 0;
  /** Frames `hold` keeps back until `release`, and frames `reorder` sends
   *  after the next frame. */
  private held: HeldFrame[] = [];
  private reordered: HeldFrame[] = [];
  private unsubscribe: Array<() => void> = [];
  /** The frame this class is writing right now: it passes the rules once,
   *  unchanged. Set only for the synchronous write, so nothing is left behind
   *  when the write does not reach the hook. */
  private writing: string | null = null;

  constructor(
    faults: readonly WireFault[],
    private readonly host: WireFaultsHost,
  ) {
    this.armed = faults.map((fault) => ({
      fault,
      owner: STATION_RULES,
      count: 0,
    }));
    host.timers.register("wireFault", (key) => {
      const effect = this.effects.get(key);
      this.effects.delete(key);
      effect?.();
    });
  }

  /** How many rules are in force. */
  get armedCount(): number {
    return this.armed.length;
  }

  /** Puts `faults` in force under `owner` (after the rules already there). */
  arm(owner: string, faults: readonly WireFault[]): void {
    const problem = wireFaultsProblem(faults);
    if (problem !== null) throw new WireFaultsError(problem);
    if (this.armed.length + faults.length > MAX_FAULTS) {
      throw new WireFaultsError(
        `${this.armed.length} rules are in force and ${faults.length} more would exceed the limit of ${MAX_FAULTS}; disarm first`,
      );
    }
    this.armed.push(...faults.map((fault) => ({ fault, owner, count: 0 })));
    this.install();
  }

  /** Takes the rules of `owner` out. Frames they held go out; returns how many
   *  rules were removed. */
  disarm(owner: string): number {
    const gone = this.armed.filter((a) => a.owner === owner);
    if (gone.length === 0) return 0;
    this.armed = this.armed.filter((a) => a.owner !== owner);
    this.releaseWhere((h) => h.rule !== null && gone.includes(h.rule));
    this.reorderedFlushWhere((h) => h.rule !== null && gone.includes(h.rule));
    if (this.armed.length === 0) this.uninstall();
    return gone.length;
  }

  /** Lets the frames held by the rule `id` (all of them without `id`) go out,
   *  in the order they were held; returns how many. */
  release(id?: string): number {
    return this.releaseWhere(
      (h) => id === undefined || h.rule?.fault.id === id,
    );
  }

  private releaseWhere(pick: (h: HeldFrame) => boolean): number {
    const out = this.held.filter(pick);
    this.held = this.held.filter((h) => !pick(h));
    for (const h of out) this.write(h.frame, h.gen);
    return out.length;
  }

  private reorderedFlushWhere(pick: (h: HeldFrame) => boolean): void {
    const out = this.reordered.filter(pick);
    this.reordered = this.reordered.filter((h) => !pick(h));
    for (const h of out) this.write(h.frame, h.gen);
  }

  /** Hooks the socket (once): frames are seen as they leave and arrive. */
  install(): void {
    if (this.unsubscribe.length > 0) return;
    const { socket } = this.host;
    socket.setFrameFault((raw) => this.outgoing(raw));
    this.unsubscribe.push(
      socket.observers.on("frameReceived", ({ raw }) => this.incoming(raw)),
      socket.observers.on("closed", ({ cause }) => {
        // Frames held for a connection that is gone are lost with it.
        this.held = [];
        this.reordered = [];
        if (cause === "disposed" || cause === "manual") return;
        this.requestActions.clear();
        this.fire("dropped", undefined);
      }),
    );
  }

  private uninstall(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    this.host.socket.setFrameFault(null);
    this.requestActions.clear();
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
    // Silence wins over everything, frames written by a rule included.
    if (this.host.clock.now() < this.silentUntil) {
      this.host.log(`fault: silence swallowed ${describeFrame(raw)}`);
      return null;
    }
    if (this.writing === raw) {
      this.writing = null;
      return raw;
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
    let out: string = raw;
    const before: string[] = [];
    const after: string[] = [];
    const behind = this.reordered;
    this.reordered = [];
    for (const rule of this.fired(name, payload)) {
      const fault = rule.fault;
      if (fault.do === "rewrite") {
        out = this.rewritten(out, fault);
      } else if (fault.do === "lose") {
        this.host.log(`fault: ${name} lost on the way; ${describeFrame(raw)}`);
        this.flush(before, after, behind);
        return null;
      } else if (fault.do === "delay") {
        this.host.log(`fault: ${name} delayed ${fault.forMs} ms`);
        this.later(out, fault.forMs ?? 0);
        this.flush(before, after, behind);
        return null;
      } else if (fault.do === "duplicate") {
        for (let n = 0; n < (fault.copies ?? 1); n++) after.push(out);
      } else if (fault.do === "sendBefore" || fault.do === "sendAfter") {
        const text =
          typeof fault.frame === "string"
            ? fault.frame
            : JSON.stringify(fault.frame);
        (fault.do === "sendBefore" ? before : after).push(text);
      } else if (fault.do === "suppress") {
        this.host.log(
          `fault: ${name} suppressed (never sent), answered with ${describeFrame(JSON.stringify(fault.answer))}`,
        );
        this.answerLater(frame[1], fault.answer ?? {});
        this.flush(before, after, behind);
        return null;
      } else if (fault.do === "hold" || fault.do === "reorder") {
        if (
          this.held.length + this.reordered.length + behind.length >=
          MAX_HELD
        ) {
          this.host.log(`fault: ${fault.do} skipped, ${MAX_HELD} frames held`);
          continue;
        }
        this.keep(fault, rule, name, out);
        if (fault.do === "reorder") {
          // Earlier reordered frames stay behind the next frame that goes
          // out, in their original order, so a run of reordered frames does
          // not change the order on the wire.
          this.reordered = [...behind, ...this.reordered];
          this.flush(before, after, []);
        } else {
          this.flush(before, after, behind);
        }
        return null;
      } else if (fault.do === "malformedJson") {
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
    this.flush(before, after, behind);
    return out;
  }

  /** `before` frames go out now, `after` ones once the held frame is gone. */
  private flush(
    before: string[],
    after: string[],
    behind: readonly HeldFrame[],
  ): void {
    for (const frame of before) this.write(frame, this.host.generation());
    this.later(after, 0);
    // Frames `reorder` held go out right behind the frame that overtook them.
    for (const h of behind) {
      this.later([h.frame], 0, h.gen);
    }
  }

  /** `hold`: until `release` (or `forMs`); `reorder`: behind the next frame. */
  private keep(
    fault: WireFault,
    rule: ArmedRule,
    name: string,
    frame: string,
  ): void {
    const entry: HeldFrame = {
      rule,
      frame,
      gen: this.host.generation(),
    };
    this.host.log(
      `fault: ${name} ${fault.do === "hold" ? "held" : "reordered"}`,
    );
    if (fault.do === "reorder") {
      this.reordered.push(entry);
      return;
    }
    this.held.push(entry);
    if (fault.forMs !== undefined && fault.forMs > 0) {
      const key = String((this.seq += 1));
      this.effects.set(key, () => {
        const at = this.held.indexOf(entry);
        if (at === -1) return;
        this.held.splice(at, 1);
        this.write(entry.frame, entry.gen);
      });
      this.host.timers.arm(`wireFault:${key}`, fault.forMs);
    }
  }

  /** `suppress`: the answer arrives as if the CSMS had sent it. */
  private answerLater(id: unknown, answer: Record<string, unknown>): void {
    const gen = this.host.generation();
    const key = String((this.seq += 1));
    this.effects.set(key, () => {
      if (this.host.generation().gen !== gen.gen) return;
      this.host.socket.injectDownstream(JSON.stringify([3, id, answer]));
    });
    this.host.timers.arm(`wireFault:${key}`, 0);
  }

  private write(frame: string, gen: GenerationToken): void {
    this.writing = frame;
    try {
      this.host.sendRaw(frame, gen);
    } finally {
      this.writing = null;
    }
  }

  private later(
    frames: string | string[],
    ms: number,
    on?: GenerationToken,
  ): void {
    const list = typeof frames === "string" ? [frames] : frames;
    if (list.length === 0) return;
    const gen = on ?? this.host.generation();
    const key = String((this.seq += 1));
    this.effects.set(key, () => {
      for (const frame of list) this.write(frame, gen);
    });
    this.host.timers.arm(`wireFault:${key}`, ms);
  }

  private rewritten(raw: string, fault: WireFault): string {
    const frame = parseFrame(raw);
    if (frame === null) return raw;
    const at = frame[0] === 2 ? 3 : frame[0] === 3 ? 2 : -1;
    if (at === -1) return raw;
    const set = resolveStationRefs(fault.set, (path, ref) =>
      path === "station.now"
        ? formatStationTime(this.host.clock.now(), ref)
        : this.host.stationValue(path),
    ) as Record<string, unknown> | undefined;
    frame[at] = applyFrameEdit(frame[at], set, fault.remove);
    return JSON.stringify(frame);
  }

  private fire(name: string, payload: unknown): void {
    for (const rule of this.fired(name, payload)) this.act(rule.fault, name);
  }

  /** The rules that fire for this event, in the order they were armed. */
  private fired(name: string, payload: unknown): ArmedRule[] {
    const out: ArmedRule[] = [];
    for (const rule of this.armed) {
      const { fault } = rule;
      if (fault.when.on !== name) continue;
      if (
        fault.when.match !== undefined &&
        !deepPartialMatch(fault.when.match, payload, { matchers: true })
      ) {
        continue;
      }
      rule.count += 1;
      const nth = fault.when.nth ?? 1;
      if (fault.every === true ? rule.count >= nth : rule.count === nth) {
        out.push(rule);
      }
    }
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
    if (FRAME_ACTIONS.has(fault.do)) return;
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
