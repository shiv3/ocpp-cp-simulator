import type {
  Params,
  Result,
  StationSummary,
} from "@ocpp-cp-simulator/contracts/index";

const SUMMARIES_EVENTS_SCOPE = "summaries";

/** The wait before a failed join is tried again: doubled each time. */
const RETRY_FIRST_MS = 1_000;
const RETRY_MOST_MS = 30_000;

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
  /** Changes that overtook the answer to the subscription, the newest of each
   *  station: the answer may take long, or never come. */
  private readonly early = new Map<string, StationSummary>();
  /** Counts the joins: the outcome of any but the last says nothing. */
  private attempt = 0;
  private retryMs = RETRY_FIRST_MS;
  private retry: ReturnType<typeof setTimeout> | undefined;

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
      this.forgetAll();
      void this.scope.leave({ scope: SUMMARIES_EVENTS_SCOPE }).catch(() => {});
    };
  }

  /** Join the scope: at the first subscriber and after a reconnect. */
  join(): Promise<void> {
    this.retryMs = RETRY_FIRST_MS;
    return this.tryJoin();
  }

  private async tryJoin(): Promise<void> {
    clearTimeout(this.retry);
    const attempt = ++this.attempt;
    this.ready = false;
    // What came before is older than the answer to this call.
    this.early.clear();
    try {
      const { snapshot } = await this.scope.join({
        scope: SUMMARIES_EVENTS_SCOPE,
      });
      if (attempt !== this.attempt) return;
      this.supported = true;
      this.latest.clear();
      this.ready = true;
      this.apply([...(snapshot.summaries ?? []), ...this.early.values()]);
      this.early.clear();
    } catch (err) {
      if (attempt !== this.attempt) return;
      if ((err as { code?: unknown }).code !== "invalid_params") {
        console.warn("[RemoteChargePointService] summaries failed", err);
        this.retry = setTimeout(() => void this.tryJoin(), this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, RETRY_MOST_MS);
        return;
      }
      this.supported = false;
      for (const handler of [...this.handlers]) handler.unsupported();
    }
  }

  apply(changed: readonly StationSummary[]): void {
    if (!this.active) return;
    if (!this.ready) {
      for (const station of changed) {
        // Taken out first, so that the order is that of the last change.
        this.early.delete(station.cpId);
        this.early.set(station.cpId, station);
      }
      return;
    }
    for (const station of changed) this.latest.set(station.cpId, station);
    for (const handler of [...this.handlers]) handler.changed(changed);
  }

  /** The station is gone. */
  remove(cpId: string): void {
    this.early.delete(cpId);
    this.latest.delete(cpId);
  }

  clear(): void {
    this.handlers.clear();
    this.forgetAll();
  }

  /** Nobody follows any more: a join under way or due ends here. */
  private forgetAll(): void {
    this.attempt++;
    clearTimeout(this.retry);
    this.ready = false;
    this.early.clear();
    this.latest.clear();
  }
}
