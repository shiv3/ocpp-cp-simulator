import type { CLIEvent } from "../service";

export interface EventEnvelope {
  readonly cpId: string;
  readonly evt: CLIEvent;
  /**
   * Per charge point, 1 for the first event published for `cpId` and one more
   * for each later one (ARCH-08 step 1). Lets a client order events and see a
   * gap; no snapshot carries a matching revision yet.
   */
  readonly seq: number;
}

export type EventSink = (env: EventEnvelope) => void;

export class EventBus {
  private readonly sinks = new Map<string, Set<EventSink>>();
  private readonly seqByCp = new Map<string, number>();

  publish(cpId: string, evt: CLIEvent): void {
    const seq = (this.seqByCp.get(cpId) ?? 0) + 1;
    this.seqByCp.set(cpId, seq);
    const env: EventEnvelope = { cpId, evt, seq };
    this.deliver(cpId, env);
    this.deliver("*", env);
  }

  /** The `seq` of the last event published for `cpId`, 0 before the first. */
  lastSeq(cpId: string): number {
    return this.seqByCp.get(cpId) ?? 0;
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
