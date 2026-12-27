import type { CLIChargePointService, CLIEvent } from "../service";

export interface EventEnvelope {
  readonly cpId: string;
  readonly evt: CLIEvent;
  /**
   * Per charge point, 1 for the first event published for `cpId` and one more
   * for each later one. Present only when the bus was built with
   * `{ seq: true }` (`--event-seq`); otherwise the envelope is `{ cpId, evt }`
   * exactly as before.
   */
  readonly seq?: number;
}

export type EventSink = (env: EventEnvelope) => void;

export class EventBus {
  private readonly sinks = new Map<string, Set<EventSink>>();
  private readonly seqByCp = new Map<string, number>();
  private readonly stampSeq: boolean;

  constructor(options: { readonly seq?: boolean } = {}) {
    this.stampSeq = options.seq === true;
  }

  publish(cpId: string, evt: CLIEvent): void {
    let env: EventEnvelope = { cpId, evt };
    if (this.stampSeq) {
      const seq = (this.seqByCp.get(cpId) ?? 0) + 1;
      this.seqByCp.set(cpId, seq);
      env = { cpId, evt, seq };
    }
    this.deliver(cpId, env);
    this.deliver("*", env);
  }

  /** Publish the events of `service`; its register changes only while somebody
   *  follows them (`createRegistryEventBridge`). */
  publishAll(
    cpId: string,
    service: Pick<CLIChargePointService, "onEvent">,
  ): () => void {
    return service.onEvent((evt) => this.publish(cpId, evt), false);
  }

  subscribe(scope: string, sink: EventSink): () => void {
    let set = this.sinks.get(scope);
    if (!set) {
      set = new Set();
      this.sinks.set(scope, set);
    }
    set.add(sink);
    return () => {
      set?.delete(sink);
      if (set && set.size === 0) {
        this.sinks.delete(scope);
      }
    };
  }

  private deliver(scope: string, env: EventEnvelope): void {
    const set = this.sinks.get(scope);
    if (!set) return;
    for (const sink of set) {
      try {
        sink(env);
      } catch (err) {
        process.stderr.write(`[eventBus] sink error: ${err}\n`);
      }
    }
  }
}
