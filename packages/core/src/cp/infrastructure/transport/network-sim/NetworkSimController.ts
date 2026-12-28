import { evaluateDelayMsWithLogging } from "./LatencyPolicy";
import {
  NetworkSimPipeline,
  type CloseCause,
  type Settlement,
} from "./NetworkSimPipeline";
import { evaluateFrameFaults } from "./FrameFaultPolicy";
import { parseFrameContext, type FrameContext } from "./FrameContext";
import { draw, makeRuleRng } from "../../../shared/SeededRng";
import { sanitizeForLog } from "./logSanitize";
import {
  MAX_TIMER_MS,
  type ManualDisconnectRule,
  type PeriodicDisconnectRule,
  type ResolvedNetworkSimConfig,
} from "./config";
import type { GenerationToken } from "../../../domain/transport/networkSim";

export interface ControllerHost {
  /** `transmission` is the token the frame's `sendUpstream` was given, the
   *  same for the frame and every duplicate the simulation writes of it. */
  writeUpstream(raw: string, transmission?: object): void;
  dispatchDownstream(raw: string): void;
  requestSimulatedDisconnect(
    reconnectDelayMs: number,
    ruleId: string,
    ruleType: DisconnectRuleType,
  ): void;
  log(message: string): void;
}

/** The rule kinds that can force a disconnect (#448). */
export type DisconnectRuleType =
  ManualDisconnectRule["type"] | PeriodicDisconnectRule["type"];

export type { GenerationToken };

type PipelineShutdown = {
  reason: "socket_closed" | "disposed";
  closeCause?: CloseCause;
};

type PeriodicTimer = {
  handle: ReturnType<typeof setTimeout>;
  dueAt: number;
  rule: PeriodicDisconnectRule;
};

export class NetworkSimController {
  private resolved: ResolvedNetworkSimConfig | undefined;
  private ruleRngs = new Map<string, () => number>();
  private readonly periodicTimers = new Map<string, PeriodicTimer>();
  private upstreamPipeline: NetworkSimPipeline;
  private downstreamPipeline: NetworkSimPipeline;
  private pipelinesStopped = false;
  private isOpen = false;
  private disposed = false;
  private configRevision = 0;
  private disconnectRequestedThisSession = false;
  /**
   * #930: sustained payload caps. A frame occupies the link for
   * `bytes / cap` seconds, one frame at a time per direction; `linkFreeAt` is
   * when the previous frame has finished. Independent of the latency rules,
   * and in force even when they are disabled.
   */
  private bandwidth: { up: number | null; down: number | null } = {
    up: null,
    down: null,
  };
  private linkFreeAt: { up: number; down: number } = { up: 0, down: 0 };

  public constructor(
    private readonly host: ControllerHost,
    private readonly chargePointId: string,
  ) {
    [this.upstreamPipeline, this.downstreamPipeline] = this.createPipelines();
  }

  public applyConfig(resolved: ResolvedNetworkSimConfig): void {
    this.cancelPeriodicTimers();
    this.resolved = resolved;
    this.configRevision += 1;

    const ruleRngs = new Map<string, () => number>();
    for (const ruleId of Object.keys(resolved.rules)) {
      ruleRngs.set(ruleId, makeRuleRng(resolved.seed, ruleId));
    }
    this.ruleRngs = ruleRngs;

    // Queued frames remain in their current pipelines with their enqueue-time
    // deadlines; only future evaluations and periodic schedules are replaced.
    if (this.isOpen && resolved.enabled && !this.disposed) {
      this.armPeriodicTimers();
    }
  }

  /** Set the sustained caps (bytes per second); `null` removes one. */
  public setBandwidthLimits(limits: {
    upstreamBytesPerSecond: number | null;
    downstreamBytesPerSecond: number | null;
  }): void {
    const next = {
      up: limits.upstreamBytesPerSecond,
      down: limits.downstreamBytesPerSecond,
    };
    // Only a changed cap starts from an idle link (frames already queued keep
    // the deadlines they were given). A call with unchanged caps, such as a
    // link-state change, must not forget the queued frames' transmission time.
    if (next.up !== this.bandwidth.up) this.linkFreeAt.up = 0;
    if (next.down !== this.bandwidth.down) this.linkFreeAt.down = 0;
    this.bandwidth = next;
  }

  /**
   * The extra delay a frame of this size needs on a capped direction: its
   * transmission time plus the wait for the frames ahead of it. The frame's
   * deadline is therefore the moment its last byte would have crossed the
   * link, which also keeps FIFO order. Payload bytes only: no WebSocket, TLS
   * or TCP overhead is modelled.
   */
  private bandwidthDelayMs(
    direction: "up" | "down",
    raw: string,
  ): { delayMs: number; commit: () => void } {
    const cap = this.bandwidth[direction];
    if (cap === null) return { delayMs: 0, commit: () => {} };
    const now = Date.now();
    const bytes = new TextEncoder().encode(raw).byteLength;
    const start = Math.max(now, this.linkFreeAt[direction]);
    const finish = start + Math.ceil((bytes * 1000) / cap);
    // The link is only occupied once the frame is accepted: the caller commits
    // after `enqueue` succeeded, so a frame dropped for overflow costs no time.
    return {
      delayMs: finish - now,
      commit: () => {
        this.linkFreeAt[direction] = finish;
      },
    };
  }

  private upstreamFault: ((raw: string) => string | null) | null = null;

  /** Rewrite (a string) or swallow (`null`) each upstream frame: the faults
   *  of the station (`chargerCapabilities.faults`). A swallowed frame is lost
   *  on the wire, the sender saw a successful write. */
  public setUpstreamFault(
    fault: ((raw: string) => string | null) | null,
  ): void {
    this.upstreamFault = fault;
  }

  public sendUpstream(
    frame: string,
    onSettled?: (settlement: Settlement) => void,
    transmission?: object,
  ): boolean {
    const raw = this.upstreamFault ? this.upstreamFault(frame) : frame;
    if (raw === null) {
      onSettled?.({ outcome: "written" });
      return true;
    }
    if (this.resolved?.enabled !== true) {
      const throttle = this.bandwidthDelayMs("up", raw);
      if (throttle.delayMs > 0) {
        const accepted = this.upstreamPipeline.enqueue(
          raw,
          throttle.delayMs,
          onSettled,
          transmission,
        );
        if (accepted) throttle.commit();
        return accepted;
      }
      // When disabled, only take the synchronous fast path if the pipeline is empty.
      // If frames are still draining from a prior enabled state, enqueue with 0 delay
      // to preserve FIFO ordering.
      if (this.upstreamPipeline.size === 0) {
        if (transmission === undefined) this.host.writeUpstream(raw);
        else this.host.writeUpstream(raw, transmission);
        onSettled?.({ outcome: "written" });
        return true;
      }
      return this.upstreamPipeline.enqueue(raw, 0, onSettled, transmission);
    }

    const frameContext = parseFrameContext(raw, "upstream");
    const { delayMs, matchedRules } = evaluateDelayMsWithLogging(
      frameContext,
      this.resolved.rules,
      (ruleId) => this.rngFor(ruleId),
    );

    // Log each matched latency rule
    for (const { ruleId, delayMs: ruleDelay } of matchedRules) {
      if (ruleDelay > 0) {
        const sanitizedRuleId = sanitizeForLog(ruleId);
        const sanitizedAction = sanitizeForLog(frameContext.action ?? "");
        const sanitizedMessageId = sanitizeForLog(frameContext.messageId ?? "");
        this.host.log(
          `[RULE:${sanitizedRuleId}] LATENCY +${ruleDelay}ms → ${sanitizedAction} (${sanitizedMessageId})`,
        );
      }
    }

    const faults = this.applyFrameFaults(frameContext);
    if (faults.dropped) {
      // Lost on the wire: the sender saw a successful write.
      onSettled?.({ outcome: "written" });
      return true;
    }

    const throttle = this.bandwidthDelayMs("up", raw);
    const accepted = this.upstreamPipeline.enqueue(
      raw,
      delayMs + throttle.delayMs,
      onSettled,
      transmission,
    );
    if (!accepted) return false;
    throttle.commit();
    for (let copy = 0; copy < faults.copies; copy += 1) {
      const extra = this.bandwidthDelayMs("up", raw);
      const copied = this.upstreamPipeline.enqueue(
        raw,
        delayMs + extra.delayMs,
        undefined,
        transmission,
      );
      if (!copied) break;
      extra.commit();
    }
    return true;
  }

  public receiveDownstream(raw: string): void {
    if (this.resolved?.enabled !== true) {
      const throttle = this.bandwidthDelayMs("down", raw);
      if (throttle.delayMs > 0) {
        if (this.downstreamPipeline.enqueue(raw, throttle.delayMs)) {
          throttle.commit();
        } else {
          this.host.log(
            `Network simulation discarded downstream frame for ${this.chargePointId}: queue_overflow`,
          );
        }
        return;
      }
      // When disabled, only take the synchronous fast path if the pipeline is empty.
      // If frames are still draining from a prior enabled state, enqueue with 0 delay
      // to preserve FIFO ordering.
      if (this.downstreamPipeline.size === 0) {
        this.host.dispatchDownstream(raw);
        return;
      }
      if (!this.downstreamPipeline.enqueue(raw, 0)) {
        this.host.log(
          `Network simulation discarded downstream frame for ${this.chargePointId}: queue_overflow`,
        );
      }
      return;
    }

    const frameContext = parseFrameContext(raw, "downstream");
    const { delayMs, matchedRules } = evaluateDelayMsWithLogging(
      frameContext,
      this.resolved.rules,
      (ruleId) => this.rngFor(ruleId),
    );

    // Log each matched latency rule
    for (const { ruleId, delayMs: ruleDelay } of matchedRules) {
      if (ruleDelay > 0) {
        const sanitizedRuleId = sanitizeForLog(ruleId);
        const sanitizedAction = sanitizeForLog(frameContext.action ?? "");
        const sanitizedMessageId = sanitizeForLog(frameContext.messageId ?? "");
        this.host.log(
          `[RULE:${sanitizedRuleId}] LATENCY +${ruleDelay}ms → ${sanitizedAction} (${sanitizedMessageId})`,
        );
      }
    }

    const faults = this.applyFrameFaults(frameContext);
    if (faults.dropped) {
      return;
    }

    for (let copy = 0; copy <= faults.copies; copy += 1) {
      const throttle = this.bandwidthDelayMs("down", raw);
      if (this.downstreamPipeline.enqueue(raw, delayMs + throttle.delayMs)) {
        throttle.commit();
      } else {
        this.host.log(
          `Network simulation discarded downstream frame for ${this.chargePointId}: queue_overflow`,
        );
        return;
      }
    }
  }

  /** Apply the drop and duplicate rules to one frame and log what fired. */
  private applyFrameFaults(frameContext: FrameContext): {
    dropped: boolean;
    copies: number;
  } {
    const resolved = this.resolved;
    if (resolved === undefined) {
      return { dropped: false, copies: 0 };
    }
    const decision = evaluateFrameFaults(frameContext, resolved.rules, (id) =>
      this.rngFor(id),
    );
    const where = `${frameContext.direction} ${sanitizeForLog(
      frameContext.action ?? "",
    )} (${sanitizeForLog(frameContext.messageId ?? "")})`;
    if (decision.droppedBy !== undefined) {
      this.host.log(
        `[RULE:${sanitizeForLog(decision.droppedBy)}] DROP ${where}`,
      );
      return { dropped: true, copies: 0 };
    }
    for (const ruleId of decision.duplicatedBy) {
      this.host.log(`[RULE:${sanitizeForLog(ruleId)}] DUPLICATE ${where}`);
    }
    return { dropped: false, copies: decision.duplicatedBy.length };
  }

  public onSocketOpen(): void {
    if (this.disposed) {
      return;
    }

    this.isOpen = true;
    this.disconnectRequestedThisSession = false;
    if (this.pipelinesStopped) {
      [this.upstreamPipeline, this.downstreamPipeline] = this.createPipelines();
      this.pipelinesStopped = false;
    }

    this.cancelPeriodicTimers();
    if (this.resolved?.enabled === true) {
      this.armPeriodicTimers();
    }
  }

  public shutdownPipelines(settlement: PipelineShutdown): void {
    this.isOpen = false;
    this.cancelPeriodicTimers();
    this.upstreamPipeline.shutdown(settlement);
    this.downstreamPipeline.shutdown(settlement);
    this.pipelinesStopped = true;
  }

  public triggerManualDisconnect(
    ruleId: string,
  ): { ok: true } | { ok: false; error: "sim_disabled" | "rule_not_manual" } {
    if (this.resolved?.enabled !== true) {
      return { ok: false, error: "sim_disabled" };
    }

    const rule = this.resolved.rules[ruleId];
    if (rule?.type !== "manual-disconnect") {
      return { ok: false, error: "rule_not_manual" };
    }

    if (!this.disconnectRequestedThisSession) {
      this.disconnectRequestedThisSession = true;
      const sanitizedRuleId = sanitizeForLog(ruleId);
      this.host.log(
        `[RULE:${sanitizedRuleId}] DISCONNECT forced; reconnect blocked ${rule.reconnectDelayMs}ms`,
      );
      this.host.requestSimulatedDisconnect(
        rule.reconnectDelayMs,
        ruleId,
        rule.type,
      );
    }
    return { ok: true };
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }

    this.shutdownPipelines({ reason: "disposed" });
    this.disposed = true;
  }

  private createPipelines(): [NetworkSimPipeline, NetworkSimPipeline] {
    return [
      new NetworkSimPipeline((raw, transmission) => {
        if (transmission === undefined) this.host.writeUpstream(raw);
        else this.host.writeUpstream(raw, transmission);
      }),
      new NetworkSimPipeline((raw) => this.host.dispatchDownstream(raw), {
        onDiscard: (_raw, settlement) => {
          this.host.log(
            `Network simulation discarded downstream frame for ${this.chargePointId}: ${settlement.outcome}`,
          );
        },
      }),
    ];
  }

  private rngFor(ruleId: string): () => number {
    const rng = this.ruleRngs.get(ruleId);
    if (rng === undefined) {
      throw new Error(`Missing network simulation RNG for rule "${ruleId}"`);
    }
    return rng;
  }

  private armPeriodicTimers(): void {
    const resolved = this.resolved;
    if (
      resolved === undefined ||
      !resolved.enabled ||
      !this.isOpen ||
      this.disposed
    ) {
      return;
    }

    for (const ruleId of Object.keys(resolved.rules)) {
      const rule = resolved.rules[ruleId];
      if (rule.type === "periodic-disconnect") {
        this.armPeriodicTimer(
          ruleId,
          rule,
          this.configRevision,
          this.rngFor(ruleId),
        );
      }
    }
  }

  private armPeriodicTimer(
    ruleId: string,
    rule: PeriodicDisconnectRule,
    revision: number,
    rng: () => number,
  ): void {
    if (!this.isOpen || this.disposed || revision !== this.configRevision) {
      return;
    }

    const jitter =
      rule.intervalJitterMs === undefined
        ? 0
        : draw(rng, rule.intervalJitterMs);
    const scheduledInterval = Math.min(MAX_TIMER_MS, rule.intervalMs + jitter);

    // Each rule owns exactly one timer. Removing the firing handle before the
    // host callback prevents the same interval from being observed twice.
    const handle = setTimeout(
      () => this.firePeriodicTimers(ruleId, handle),
      scheduledInterval,
    );
    const timer: PeriodicTimer = {
      handle,
      dueAt: Date.now() + scheduledInterval,
      rule,
    };
    this.periodicTimers.set(ruleId, timer);
  }

  private firePeriodicTimers(
    firingRuleId: string,
    firingHandle: ReturnType<typeof setTimeout>,
  ): void {
    if (this.periodicTimers.get(firingRuleId)?.handle !== firingHandle) {
      return;
    }

    const now = Date.now();
    const dueTimers = Array.from(this.periodicTimers.entries()).filter(
      ([, timer]) => timer.dueAt <= now,
    );

    // Iterate a snapshot because the host may synchronously close the socket
    // and clear the live timer map. Only the first armed timer in a socket
    // session requests a disconnect; schedules restart on the next open.
    for (const [ruleId, timer] of dueTimers) {
      if (this.periodicTimers.get(ruleId)?.handle !== timer.handle) {
        continue;
      }

      clearTimeout(timer.handle);
      this.periodicTimers.delete(ruleId);
      if (this.disconnectRequestedThisSession) {
        continue;
      }

      this.disconnectRequestedThisSession = true;
      const sanitizedRuleId = sanitizeForLog(ruleId);
      this.host.log(
        `[RULE:${sanitizedRuleId}] DISCONNECT forced; reconnect blocked ${timer.rule.reconnectDelayMs}ms`,
      );
      this.host.requestSimulatedDisconnect(
        timer.rule.reconnectDelayMs,
        ruleId,
        timer.rule.type,
      );
    }
  }

  private cancelPeriodicTimers(): void {
    for (const timer of this.periodicTimers.values()) {
      clearTimeout(timer.handle);
    }
    this.periodicTimers.clear();
  }
}
