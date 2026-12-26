/**
 * The replay itself, independent of the socket: it is given a transport (send
 * a text frame, receive text frames, learn of a close) and a clock, plays the
 * station side of a {@link ReplayPlan} and returns the verdict. The CLI wires
 * a WebSocket and the wall clock to it; the unit tests wire a fake CSMS and
 * a virtual clock.
 *
 * Sending: the CALLs go out in recorded order. Before CALL n the player
 * waits for the live replies to the CALLs whose reply the recording had
 * already received at that point (`PlannedCall.awaits`), then for the recorded
 * gap (scaled by `speed`, capped by `maxGapMs`), counted from the later of the
 * previous send and those replies. CALLs the recording sent without waiting
 * for a reply are sent without waiting.
 *
 * Receiving: a CSMS CALL is matched by action, in order, and answered with
 * the recorded reply; see {@link CsmsCallMatcher}.
 */
import { CsmsCallMatcher } from "./matcher";
import {
  TransactionIdMap,
  callFrame,
  notImplementedFrame,
  replyFrame,
  rewritePayload,
  type RewriteOptions,
} from "./rewrite";
import type { PlannedCall, RecordedReply, ReplayPlan } from "./types";
import {
  buildVerdict,
  compareReplies,
  type CallVerdict,
  type CsmsCallVerdict,
  type ReplayVerdict,
} from "./verdict";

export interface ReplayTransport {
  send(text: string): void;
  onMessage(handler: (text: string) => void): void;
  /** Called once when the connection ends, with a short reason. */
  onClose(handler: (reason: string) => void): void;
}

export interface ReplayClock {
  now(): number;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export interface ReplayOptions extends RewriteOptions {
  /** Gap scale: 1 = as recorded, 2 = twice as fast, 0 = no waiting. */
  readonly speed: number;
  /** Longest wait before a single CALL, after scaling. */
  readonly maxGapMs?: number;
  readonly onUnexpectedCall: "not-implemented" | "fail";
  /** How long to wait for the reply to one CALL. */
  readonly replyTimeoutMs: number;
  /** After the last reply, how long to wait for CSMS CALLs still missing. */
  readonly settleMs: number;
  readonly newId?: () => string;
  /** Sees every frame the player sends or receives. */
  readonly tap?: (
    direction: "cp-to-csms" | "csms-to-cp",
    text: string,
    atMs: number,
  ) => void;
}

export interface ReplayResult {
  readonly verdict: ReplayVerdict;
  /** Set when the connection ended before the replay did. */
  readonly transportError?: string;
}

function toLiveReply(frame: unknown[]): RecordedReply | undefined {
  if (frame[0] === 3) return { kind: "CALLRESULT", payload: frame[2] };
  if (frame[0] === 4)
    return {
      kind: "CALLERROR",
      payload: {},
      errorCode: String(frame[2]),
      errorDescription: String(frame[3] ?? ""),
      errorDetails: frame[4],
    };
  return undefined;
}

export async function runReplay(
  plan: ReplayPlan,
  transport: ReplayTransport,
  clock: ReplayClock,
  options: ReplayOptions,
): Promise<ReplayResult> {
  const newId = options.newId ?? (() => crypto.randomUUID());
  const matcher = new CsmsCallMatcher(plan.csmsCalls);
  const txIds = new TransactionIdMap();
  const calls: CallVerdict[] = [];
  const csmsCalls: CsmsCallVerdict[] = [];
  const stop = new AbortController();
  let aborted: string | undefined;
  let transportError: string | undefined;
  let notifyArrival: (() => void) | undefined;

  const abort = (reason: string): void => {
    aborted ??= reason;
    stop.abort();
  };
  const emit = (direction: "cp-to-csms" | "csms-to-cp", text: string): void =>
    options.tap?.(direction, text, clock.now());
  const send = (text: string): void => {
    emit("cp-to-csms", text);
    transport.send(text);
  };

  interface Sent {
    readonly call: PlannedCall;
    readonly messageId: string;
    settle(reply: RecordedReply | undefined): void;
    readonly done: Promise<void>;
    repliedAt: number;
  }
  const byLiveId = new Map<string, Sent>();
  const sentList: Sent[] = [];

  const verdictOf = (s: Sent, live: RecordedReply | undefined): CallVerdict => {
    const base = {
      index: s.call.index,
      action: s.call.action,
      recordedMessageId: s.call.messageId,
      sentMessageId: s.messageId,
    };
    if (live === undefined)
      return { ...base, outcome: "no-reply", differences: [] };
    if (s.call.recordedReply === undefined)
      return { ...base, outcome: "no-recorded-reply", differences: [] };
    const differences = compareReplies(s.call.recordedReply, live);
    return {
      ...base,
      outcome: differences.length === 0 ? "equal" : "different",
      differences,
    };
  };

  const onReply = (frame: unknown[]): void => {
    const sent = byLiveId.get(String(frame[1]));
    const live = toLiveReply(frame);
    if (!sent || !live) return;
    byLiveId.delete(sent.messageId);
    if (
      live.kind === "CALLRESULT" &&
      sent.call.action === "StartTransaction" &&
      plan.ocppVersion.startsWith("1.")
    )
      txIds.learn(sent.call.recordedReply?.payload, live.payload);
    sent.settle(live);
  };

  const onCsmsCall = (frame: unknown[]): void => {
    const liveId = String(frame[1]);
    const action = String(frame[2]);
    const m = matcher.match(action);
    if (m.kind === "extra") {
      csmsCalls.push({
        action,
        liveMessageId: liveId,
        result: "extra",
        answered: "not-implemented",
      });
      send(notImplementedFrame(liveId));
      if (options.onUnexpectedCall === "fail")
        abort(`the CSMS sent ${action}, which the recording does not have`);
      return;
    }
    const reply = m.recorded.reply;
    csmsCalls.push({
      action,
      liveMessageId: liveId,
      result: m.outOfOrder ? "out-of-order" : "matched",
      recordedIndex: m.recorded.index,
      answered: reply ? "recorded" : "no-recorded-reply",
    });
    send(
      reply
        ? replyFrame(reply, liveId, clock.now(), options)
        : notImplementedFrame(liveId),
    );
    if (matcher.missing().length === 0) notifyArrival?.();
  };

  transport.onMessage((text) => {
    emit("csms-to-cp", text);
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(frame) || frame.length < 3) return;
    if (frame[0] === 2) onCsmsCall(frame);
    else onReply(frame);
  });
  transport.onClose((reason) => {
    transportError ??= reason;
    abort(`connection closed: ${reason}`);
    for (const s of sentList) s.settle(undefined);
    notifyArrival?.();
  });

  const sendCall = (call: PlannedCall): Sent => {
    const messageId = options.raw ? call.messageId : newId();
    const payload = options.raw
      ? call.payload
      : txIds.apply(
          call.action,
          rewritePayload(call.payload, call.timestampMs, clock.now(), options),
        );
    let settle!: Sent["settle"];
    let settled = false;
    const timer = new AbortController();
    const done = new Promise<void>((resolve) => {
      settle = (reply) => {
        if (settled) return;
        settled = true;
        timer.abort();
        sent.repliedAt = clock.now();
        calls.push(verdictOf(sent, reply));
        resolve();
      };
    });
    const sent: Sent = { call, messageId, settle, done, repliedAt: 0 };
    byLiveId.set(messageId, sent);
    sentList.push(sent);
    void clock.sleep(options.replyTimeoutMs, timer.signal).then(() => {
      if (!settled) settle(undefined);
    });
    send(callFrame(call, messageId, payload, options.raw));
    return sent;
  };

  const waitFor = (ms: number): Promise<void> =>
    ms <= 0 ? Promise.resolve() : clock.sleep(ms, stop.signal);

  let lastSendAt = clock.now();
  for (const call of plan.calls) {
    if (aborted !== undefined) break;
    let readyAt = lastSendAt;
    for (const m of call.awaits) {
      const dep = sentList[m];
      if (dep === undefined) continue;
      await dep.done;
      readyAt = Math.max(readyAt, dep.repliedAt);
    }
    if (aborted !== undefined) break;
    const scaled = options.speed > 0 ? call.gapMs / options.speed : 0;
    const gap = Math.min(scaled, options.maxGapMs ?? Infinity);
    await waitFor(readyAt + gap - clock.now());
    if (aborted !== undefined) break;
    sendCall(call);
    lastSendAt = clock.now();
  }
  await Promise.all(sentList.map((s) => s.done));

  if (aborted === undefined && matcher.missing().length > 0) {
    await new Promise<void>((resolve) => {
      notifyArrival = resolve;
      void clock.sleep(options.settleMs, stop.signal).then(resolve);
    });
  }
  if (aborted !== undefined && sentList.length < plan.calls.length)
    aborted = `${aborted}; ${sentList.length} of ${plan.calls.length} CALLs sent`;

  calls.sort((a, b) => a.index - b.index);
  return {
    verdict: buildVerdict({
      chargePointId: plan.chargePointId,
      ocppVersion: plan.ocppVersion,
      calls,
      csmsCalls,
      missing: matcher
        .missing()
        .map((c) => ({ index: c.index, action: c.action })),
      ...(aborted !== undefined ? { aborted } : {}),
    }),
    ...(transportError !== undefined ? { transportError } : {}),
  };
}
