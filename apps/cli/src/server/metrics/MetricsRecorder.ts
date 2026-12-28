import {
  LogLevel,
  LogType,
  type LogEntry,
  type Logger,
} from "@ocpp-cp-simulator/core/cp/shared/Logger";
import { TraceCorrelator } from "@ocpp-cp-simulator/trace/TraceCorrelator";
import {
  logLineToTraceRecord,
  type SerializedLogLine,
} from "@ocpp-cp-simulator/trace/logEntryToTrace";
import type { TraceRecord } from "@open-ocpp-trace/core";
import { isSoapVersion } from "@ocpp-cp-simulator/core/cp/domain/types/OcppVersion";
import { toTraceOcppVersion } from "@ocpp-cp-simulator/trace/traceOcppVersion";

export interface MetricsAttachContext {
  readonly cpId: string;
  readonly ocppVersion?: string;
  readonly logger: Logger;
}

/**
 * Histogram buckets for OCPP call round-trip, in seconds.
 *
 * Chosen around what matters for a CSMS under test rather than for even
 * spacing: anything under 100 ms is "fast", the 1-5 s band is where a
 * struggling CSMS shows up, and 30 s is the per-CALL watchdog, so the +Inf
 * bucket only ever holds calls that outlived their timeout.
 */
export const CALL_DURATION_BUCKETS_SECONDS = [
  0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30,
] as const;

/**
 * The line `OCPPWebSocket` writes when its backoff timer fires.
 *
 * Counting from the log stream keeps the daemon's metrics out of the transport
 * layer, which also runs in the browser and has no business importing a
 * Prometheus recorder. The coupling to the wording is real, so a test asserts
 * the exact line the transport emits still matches.
 */
export const RECONNECT_ATTEMPT_PREFIX = "Attempting reconnection";

/**
 * The line the per-CALL watchdog (1.6J) or `MessageTimeout` timer (2.x) writes when it fires.
 *
 * Abandoned CALLs are invisible to the duration histogram by construction: a
 * duration is only observed when the answering CALLRESULT/CALLERROR arrives,
 * so a CSMS that never answers produces no observation at all — a saturated
 * CSMS would read as "no slow calls, no errors", the exact opposite of the
 * truth. This line is the only place the process learns a call was given up
 * on, so it feeds {@link MetricsRecorder.callTimeouts}.
 *
 * Matched off the log stream for the same reason reconnects are: the transport
 * also runs in the browser and has no business importing a Prometheus
 * recorder. The coupling to the wording is real, so a test drives the real
 * handler's watchdog and asserts the emitted line still matches.
 *
 * The 2.x pipeline writes the same shape when a CALL's `MessageTimeout`
 * expires (`callTimeoutLineV201`, NEED-27), so 2.0.1 and 2.1 CALLs are counted
 * here too; a test pins that line to this pattern.
 * Nothing else feeds this counter: a {@link MAX_PENDING_CALLS} eviction is a
 * capacity event in this recorder, not a protocol event on the wire, and is
 * counted separately as {@link MetricsRecorder.pendingEvictions}.
 */
export const CALL_TIMEOUT_LINE =
  /^CALL (\S+) \(([^)]*)\) timed out after \d+ms/;

/**
 * SOAP wire lines, which `logLineToTraceRecord` does not parse.
 *
 * That parser only recognises the OCPP-J `Sent: [...]` / `Received: [...]`
 * frames; passing `transport: "soap"` changes the label on a record, not what
 * gets recognised. So SOAP charge points would have been counted in the gauges
 * and silent in every counter. `OCPPSoapHandler` names the operation right in
 * the line, which is enough for the message counters.
 *
 * Durations are OCPP-J only: a SOAP exchange carries no message id in the log
 * line, so there is nothing to correlate a response back to its request with.
 */
const SOAP_REQUEST_PREFIX = "SOAP POST ";
const SOAP_RESPONSE_PREFIX = "SOAP response ";
/** CS→CP callbacks, logged by `OCPPSoapServer` rather than the outbound handler. */
const SOAP_INBOUND_PREFIX = "SOAP request ";
const SOAP_INBOUND_RESPONSE_PREFIX = "SOAP reply ";

/**
 * Prefix to direction. The outbound handler (`OCPPSoapHandler`) logs the two
 * CP→CSMS lines; the callback server (`OCPPSoapServer`) logs the two CS→CP
 * ones. Counting only the first pair left every inbound SOAP exchange — a
 * `Reset` or `RemoteStartTransaction` arriving on the callback endpoint —
 * missing from the exposition while the docs claimed SOAP coverage.
 */
const SOAP_LINE_PREFIXES: ReadonlyArray<
  readonly [string, "cp-to-csms" | "csms-to-cp"]
> = [
  [SOAP_REQUEST_PREFIX, "cp-to-csms"],
  [SOAP_RESPONSE_PREFIX, "csms-to-cp"],
  [SOAP_INBOUND_PREFIX, "csms-to-cp"],
  [SOAP_INBOUND_RESPONSE_PREFIX, "cp-to-csms"],
];

/** `"SOAP POST BootNotification: <xml>"` to `"BootNotification"`. */
function soapOperation(message: string, prefix: string): string | null {
  const rest = message.slice(prefix.length);
  const colon = rest.indexOf(":");
  const operation = (colon < 0 ? rest : rest.slice(0, colon)).trim();
  return operation.length > 0 ? operation : null;
}

/**
 * How many in-flight CALLs are remembered for latency correlation.
 *
 * A CALL whose answer never arrives would otherwise leak one entry per message
 * for the life of the daemon. The map is trimmed oldest-first past this size:
 * losing a duration sample is the right trade against unbounded growth in a
 * process expected to run for days.
 *
 * An eviction is **never** a timeout. It says this recorder's correlation
 * cache is full — the transport has abandoned nothing, and the CSMS may answer
 * the evicted CALL a millisecond later. Counting evictions as timeouts made
 * the timeout counter report load rather than failure, and worst at exactly
 * the fleet sizes a scale benchmark exists to measure, since 4096 concurrent
 * pending CALLs is a big-fleet condition. Evictions are counted on their own
 * as {@link MetricsRecorder.pendingEvictions}; what they cost is duration
 * samples, which is what that counter is there to disclose.
 */
const MAX_PENDING_CALLS = 4_096;

/**
 * How many distinct `action` labels the exposition may carry.
 *
 * The action comes off the wire, so a CSMS sending unsupported or fuzzed
 * actions would mint a permanent Prometheus series per value — the same
 * unbounded-cardinality failure the `cpId` label is forbidden for, arriving
 * through a different door. Past this many distinct actions everything else
 * is folded into `other`, and anything that does not look like an OCPP action
 * name is folded there immediately.
 */
const MAX_ACTION_LABELS = 128;

/** Label used for an unrecognisable or over-the-cap action. */
const OTHER_ACTION = "other";

/** OCPP action names are PascalCase identifiers; nothing else is one. */
const ACTION_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

interface PendingCall {
  readonly action: string;
  readonly startedAtMs: number;
  /**
   * Whether the watchdog already counted this call as abandoned.
   *
   * The entry is kept rather than deleted so a late answer still records its
   * (over-watchdog) duration, and the flag is what stops a repeated watchdog
   * line for the same message id from counting the call twice.
   */
  timedOut: boolean;
}

interface DurationSeries {
  buckets: number[];
  sum: number;
  count: number;
}

/**
 * Counts OCPP traffic for the `/metrics` endpoint.
 *
 * Fed from the same seam `--trace-output` uses: every charge point in every
 * mode is constructed through one `CLIChargePointService` constructor, and
 * `logLineToTraceRecord` turns its log lines into a typed record carrying the
 * action, direction and frame kind. One wiring point therefore covers OCPP-J
 * *and* SOAP and every version, where tapping the message handlers would have
 * meant one tap per handler and nothing at all for SOAP.
 *
 * Deliberately **not labelled by `cpId`**: that label is unbounded by
 * construction once a daemon holds a fleet, and a Prometheus server pays for
 * every series it has ever seen. Per-charge-point detail stays in `cp.list`
 * and the event stream.
 */
export class MetricsRecorder {
  private readonly correlator = new TraceCorrelator();
  private readonly pending = new Map<string, PendingCall>();

  /** `"<action> <direction>"` to count. */
  readonly messages = new Map<string, number>();
  /** Distinct action labels admitted so far, for the cardinality cap. */
  private readonly knownActions = new Set<string>();
  /** action to CALLERROR count. */
  readonly callErrors = new Map<string, number>();
  /** action to abandoned-CALL count. Only the transport giving up on a CALL
   *  counts here — see {@link CALL_TIMEOUT_LINE}. */
  readonly callTimeouts = new Map<string, number>();
  /** Correlation-cache evictions: in-flight CALLs dropped because more than
   *  {@link MAX_PENDING_CALLS} were pending at once. A capacity event in this
   *  recorder, never a timeout; each one costs one duration sample. */
  pendingEvictions = 0;
  /** action to histogram series. */
  readonly callDurations = new Map<string, DurationSeries>();
  /** `"<method> <outcome>"` to count. */
  readonly rpcRequests = new Map<string, number>();
  reconnects = 0;

  /** Subscribe to one charge point's log stream. Returns an unsubscribe. */
  attach(ctx: MetricsAttachContext): () => void {
    const transport = isSoapVersion(ctx.ocppVersion) ? "soap" : "json";
    const ocppVersion = toTraceOcppVersion(ctx.ocppVersion);

    const listener = (entry: LogEntry) => {
      // Logger.log() emits synchronously, so a fault here would propagate into
      // whatever OCPP code path logged the line and could take down every
      // charge point sharing the daemon. Metrics are never worth that.
      try {
        const line: SerializedLogLine = {
          timestamp: entry.timestamp.toISOString(),
          level: LogLevel[entry.level],
          type: entry.type,
          message: entry.message,
          cpId: ctx.cpId,
        };
        if (
          entry.type === LogType.WEBSOCKET &&
          entry.message.startsWith(RECONNECT_ATTEMPT_PREFIX)
        ) {
          this.countReconnect();
          return;
        }
        if (
          entry.type === LogType.OCPP &&
          this.countCallTimeoutLine(ctx.cpId, entry.message)
        ) {
          return;
        }
        if (transport === "soap" && this.countSoapLine(entry.message)) return;
        const record = logLineToTraceRecord(line, {
          ocppVersion,
          transport,
          chargePointId: ctx.cpId,
        });
        if (!record) return;
        this.correlator.observe(record);
        // The lines carry the station's time, which a simulated clock runs at
        // its own pace; how long a peer takes to answer is wall time.
        this.observe(record, ctx.cpId, Date.now());
      } catch {
        // Swallowed on purpose; see above.
      }
    };

    return ctx.logger.on("log.*", listener);
  }

  /**
   * Count one correlated trace record.
   *
   * `cpId` scopes the correlation key. OCPP message ids are only unique within
   * a connection, so in a multi-CP daemon two charge points can have
   * concurrent CALLs under the same id — without the scope the second would
   * overwrite the first, and the first answer would then be timed against the
   * wrong action and consume the entry the second answer needed.
   */
  observe(
    record: TraceRecord,
    cpId = record.chargePointId ?? "",
    atMs = Date.parse(record.timestamp),
  ): void {
    const action = this.actionLabel(record.action);
    bump(this.messages, `${action} ${record.direction}`);

    if (record.messageType === "CALL") {
      if (record.messageId && Number.isFinite(atMs)) {
        this.rememberCall(
          pendingKey(cpId, record.direction, record.messageId),
          action,
          atMs,
        );
      }
      return;
    }

    if (record.messageType === "CALLERROR") bump(this.callErrors, action);
    if (!record.messageId) return;
    // The answer travels the other way from its CALL.
    const key = pendingKey(
      cpId,
      record.direction === "csms-to-cp" ? "cp-to-csms" : "csms-to-cp",
      record.messageId,
    );
    const call = this.pending.get(key);
    if (!call) return;
    this.pending.delete(key);
    if (!Number.isFinite(atMs)) return;
    this.observeDuration(call.action, (atMs - call.startedAtMs) / 1000);
  }

  /**
   * Count a SOAP wire line. Returns whether the line was one.
   *
   * Messages only — see {@link SOAP_REQUEST_PREFIX} for why there are no SOAP
   * durations.
   */
  private countSoapLine(message: string): boolean {
    for (const [prefix, direction] of SOAP_LINE_PREFIXES) {
      if (!message.startsWith(prefix)) continue;
      const operation = soapOperation(message, prefix);
      if (operation) {
        bump(this.messages, `${this.actionLabel(operation)} ${direction}`);
      }
      return true;
    }
    return false;
  }

  /**
   * Count one abandoned CALL from the watchdog log line. Returns whether the
   * line was one.
   *
   * The pending entry is flagged rather than removed: the CSMS may still
   * answer after the watchdog released the serialization slot, and that answer
   * is a genuine over-30s duration worth observing. The flag is what keeps a
   * repeated watchdog line for the same message id from counting twice.
   */
  private countCallTimeoutLine(cpId: string, message: string): boolean {
    const m = CALL_TIMEOUT_LINE.exec(message);
    if (!m) return false;
    // The watchdog only guards the station's own CALLs.
    const key = pendingKey(cpId, "cp-to-csms", m[1]);
    const call = this.pending.get(key);
    if (call?.timedOut) return true;
    if (call) call.timedOut = true;
    bump(this.callTimeouts, call?.action ?? this.actionLabel(m[2]));
    return true;
  }

  countReconnect(): void {
    this.reconnects++;
  }

  countRpc(method: string, outcome: "ok" | "error"): void {
    bump(this.rpcRequests, `${method} ${outcome}`);
  }

  /**
   * The bounded label for a wire action. Keeps the exposition's cardinality a
   * property of this process rather than of what the CSMS decides to send.
   */
  private actionLabel(action: string | undefined): string {
    if (!action || !ACTION_NAME.test(action)) return OTHER_ACTION;
    if (this.knownActions.has(action)) return action;
    if (this.knownActions.size >= MAX_ACTION_LABELS) return OTHER_ACTION;
    this.knownActions.add(action);
    return action;
  }

  private rememberCall(
    messageId: string,
    action: string,
    startedAtMs: number,
  ): void {
    if (this.pending.size >= MAX_PENDING_CALLS) {
      const oldest = this.pending.entries().next();
      if (!oldest.done) {
        this.pending.delete(oldest.value[0]);
        // Deliberately NOT a timeout. Dropping the entry only means this
        // recorder can no longer time that CALL; the transport still has it
        // in flight and its watchdog, if it has one, will report the real
        // abandonment on its own. Counting evictions here also double-counted
        // any call whose watchdog fired after its eviction.
        this.pendingEvictions++;
      }
    }
    this.pending.set(messageId, { action, startedAtMs, timedOut: false });
  }

  private observeDuration(action: string, seconds: number): void {
    // A negative delta means the clock moved, not that the call was instant.
    if (seconds < 0) return;
    let entry = this.callDurations.get(action);
    if (!entry) {
      entry = {
        buckets: new Array<number>(CALL_DURATION_BUCKETS_SECONDS.length).fill(
          0,
        ),
        sum: 0,
        count: 0,
      };
      this.callDurations.set(action, entry);
    }
    entry.sum += seconds;
    entry.count++;
    // Cumulative buckets: Prometheus `le` means "at most", so every bucket at
    // or above the observation is incremented.
    for (let i = 0; i < CALL_DURATION_BUCKETS_SECONDS.length; i++) {
      if (seconds <= CALL_DURATION_BUCKETS_SECONDS[i]!) entry.buckets[i]!++;
    }
  }
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

let globalMetricsRecorder: MetricsRecorder | null = null;

export function setGlobalMetricsRecorder(
  recorder: MetricsRecorder | null,
): void {
  globalMetricsRecorder = recorder;
}

export function getGlobalMetricsRecorder(): MetricsRecorder | null {
  return globalMetricsRecorder;
}

/**
 * The correlation key of a pending CALL: message ids are unique per sender
 * only, so a CSMS CALL and a station CALL may share one (a CSMS counting from
 * 1, say) and still be two calls.
 */
function pendingKey(
  cpId: string,
  callDirection: string,
  messageId: string,
): string {
  return `${cpId}\u0000${callDirection}\u0000${messageId}`;
}
