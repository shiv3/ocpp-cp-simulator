import type { ReplayClock, ReplayOptions, ReplayTransport } from "../player";
import type { ReplayRecord } from "../types";

/** A virtual clock: timers fire in order when `settle` finds nothing else to do. */
export class VirtualClock implements ReplayClock {
  private t = 1_000_000;
  private timers: Array<{ at: number; fire: () => void }> = [];
  now(): number {
    return this.t;
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const entry = { at: this.t + ms, fire: resolve };
      this.timers.push(entry);
      signal?.addEventListener("abort", () => {
        this.timers = this.timers.filter((e) => e !== entry);
        resolve();
      });
    });
  }
  /** Runs `work`, advancing virtual time whenever everything is waiting. */
  async run<T>(work: Promise<T>): Promise<T> {
    let done = false;
    let value!: T;
    let error: unknown;
    work.then(
      (v) => ((value = v), (done = true)),
      (e) => ((error = e), (done = true)),
    );
    while (!done) {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      if (done) break;
      const next = this.timers.sort((a, b) => a.at - b.at).shift();
      if (!next) throw new Error("deadlock: nothing to wait for");
      this.t = Math.max(this.t, next.at);
      next.fire();
    }
    if (error !== undefined) throw error;
    return value;
  }
}

export type FakeCsmsHandler = (
  frame: unknown[],
  send: (frame: unknown[]) => void,
) => void;

/** A transport whose far end is a function. */
export class FakeTransport implements ReplayTransport {
  readonly sent: unknown[][] = [];
  private onMsg: (t: string) => void = () => {};
  private onEnd: (r: string) => void = () => {};
  constructor(private readonly csms: FakeCsmsHandler) {}
  send(text: string): void {
    const frame = JSON.parse(text) as unknown[];
    this.sent.push(frame);
    queueMicrotask(() =>
      this.csms(frame, (f) =>
        queueMicrotask(() => this.onMsg(JSON.stringify(f))),
      ),
    );
  }
  onMessage(h: (t: string) => void): void {
    this.onMsg = h;
  }
  onClose(h: (r: string) => void): void {
    this.onEnd = h;
  }
  /** The CSMS speaks first. */
  push(frame: unknown[]): void {
    this.onMsg(JSON.stringify(frame));
  }
  close(reason: string): void {
    this.onEnd(reason);
  }
}

export const baseOptions: ReplayOptions = {
  speed: 1,
  raw: false,
  keepTimestamps: false,
  onUnexpectedCall: "not-implemented",
  replyTimeoutMs: 5000,
  csmsCallTimeoutMs: 10_000,
  settleMs: 1000,
};

let n = 0;
export const sequentialIds = (): (() => string) => {
  n = 0;
  return () => `live-${++n}`;
};

export function rec(
  o: Partial<ReplayRecord> & Pick<ReplayRecord, "direction" | "messageType">,
): ReplayRecord {
  return {
    ocppVersion: "1.6",
    chargePointId: "CP1",
    timestamp: "2026-01-01T10:00:00.000Z",
    ...o,
  };
}

/** A recorded exchange: a station CALL and the CSMS's CALLRESULT. */
export function exchange(
  id: string,
  action: string,
  payload: unknown,
  reply: unknown,
  at: string,
  replyAt = at,
  cp = "CP1",
): ReplayRecord[] {
  return [
    rec({
      direction: "cp-to-csms",
      messageType: "CALL",
      messageId: id,
      action,
      payload,
      timestamp: at,
      chargePointId: cp,
    }),
    rec({
      direction: "csms-to-cp",
      messageType: "CALLRESULT",
      messageId: id,
      action,
      payload: reply,
      timestamp: replyAt,
      chargePointId: cp,
    }),
  ];
}
