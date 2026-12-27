import type {
  Params,
  Result,
  StationSummary,
} from "@ocpp-cp-simulator/contracts/index";

const SUMMARIES_EVENTS_SCOPE = "summaries";

interface SummariesScope {
  join(params: Params<"events.subscribe">): Promise<Result<"events.subscribe">>;
  leave(params: Params<"events.unsubscribe">): Promise<unknown>;
}

export interface StationSummaryHandler {
  /** Stations that are new or changed; every station the first time and after
   *  a reconnect. */
  changed(stations: readonly StationSummary[]): void;
  /** The daemon is older than the scope: follow each station instead. */
  unsupported(): void;
}

/**
 * The daemon's `"summaries"` scope, shared by everybody who follows it. The
 * daemon sends a station again only when it changed, so the latest of each is
 * kept for whoever joins later.
 */
export class StationSummarySubscription {
  private readonly handlers = new Set<StationSummaryHandler>();
  private readonly latest = new Map<string, StationSummary>();
  /** `false` once a daemon refused the scope. */
  private supported = true;
  private ready = false;
  /** Changes that overtook the answer to the subscription. */
  private early: StationSummary[] = [];

  constructor(private readonly scope: SummariesScope) {}

  get active(): boolean {
    return this.handlers.size > 0;
  }

  subscribe(handler: StationSummaryHandler): () => void {
    this.handlers.add(handler);
    if (this.handlers.size === 1) void this.join();
    else if (this.ready || !this.supported) {
      queueMicrotask(() => {
        if (!this.handlers.has(handler)) return;
        if (this.supported) handler.changed([...this.latest.values()]);
        else handler.unsupported();
      });
    }
    return () => {
      if (!this.handlers.delete(handler) || this.active) return;
      this.latest.clear();
      this.ready = false;
      void this.scope.leave({ scope: SUMMARIES_EVENTS_SCOPE }).catch(() => {});
    };
  }

  /** Join the scope: at the first subscriber and after a reconnect. */
  async join(): Promise<void> {
    this.ready = false;
    this.early = [];
    try {
      const { snapshot } = await this.scope.join({
        scope: SUMMARIES_EVENTS_SCOPE,
      });
      if (!this.active) return;
      this.supported = true;
      this.latest.clear();
      this.ready = true;
      this.apply([...(snapshot.summaries ?? []), ...this.early.splice(0)]);
    } catch (err) {
      if ((err as { code?: unknown }).code !== "invalid_params") {
        console.warn("[RemoteChargePointService] summaries failed", err);
        return;
      }
      this.supported = false;
      for (const handler of [...this.handlers]) handler.unsupported();
    }
  }

  apply(changed: readonly StationSummary[]): void {
    if (!this.ready) {
      this.early.push(...changed);
      return;
    }
    for (const station of changed) this.latest.set(station.cpId, station);
    for (const handler of [...this.handlers]) handler.changed(changed);
  }

  clear(): void {
    this.handlers.clear();
    this.latest.clear();
  }
}
