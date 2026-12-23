import {
  unrefTimerHandle,
  type SimClock,
  type TimerHandle,
} from "../../shared/clock";
import {
  setExternalLimitProvider,
  type ExternalLimitSide,
  type ExternalLimitValue,
  type ExternalTerm,
} from "../connector/ExternalLimit";

/**
 * The station's external electrical limits with their leases (#931,
 * docs/analyses/ems-lms-cosimulation-interop.md D5).
 *
 * - A limit belongs to a `source` and a connector (EVSE). A source edits only
 *   its own entry; writing again with the same source replaces it.
 * - Several sources combine by the tightest cap (`min`, in the resolver), so
 *   there is no last-write-wins between controllers.
 * - Every limit has a lease on the station's simulation clock: `ttlMs`
 *   (default {@link DEFAULT_TTL_MS}) or an absolute `validUntil`. When the
 *   lease runs out the limit falls away, and what it capped recovers at once.
 *   A controller that wants to keep its cap renews before then.
 * - In memory only, independent of OCPP: neither a WebSocket outage nor an
 *   OCPP `Reset` clears it, and it is not persisted (a lease does not outlive
 *   its holder).
 */

/** The lease of a limit set without `ttlMs` or `validUntil`. */
export const DEFAULT_TTL_MS = 60_000;
/** The longest lease: a day. A longer hold hides a controller that died. */
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** At most this many sources per connector. */
export const MAX_SOURCES_PER_CONNECTOR = 8;
const SOURCE_PATTERN = /^[a-z0-9._-]{1,64}$/;

export interface ExternalLimitRequest {
  connectorId: number;
  source: string;
  maxPowerW?: number;
  maxCurrentA?: number;
  /** Default `"grid"`. */
  side?: ExternalLimitSide;
  /** Lease length in ms from now; not together with {@link validUntil}. */
  ttlMs?: number;
  /** Lease end in simulation-clock epoch ms; not together with
   *  {@link ttlMs}. */
  validUntil?: number;
}

export interface ExternalLimitLeaseRequest {
  ttlMs?: number;
  validUntil?: number;
}

/** One stored limit and its lease. */
export interface ExternalLimitLease {
  connectorId: number;
  source: string;
  maxPowerW?: number;
  maxCurrentA?: number;
  side: ExternalLimitSide;
  /** Simulation-clock epoch ms the limit was last set or renewed. */
  setAt: number;
  /** Simulation-clock epoch ms the limit falls away. */
  validUntil: number;
}

export type ExternalLimitErrorCode = "invalid_params" | "not_found";

export class ExternalLimitError extends Error {
  constructor(
    readonly code: ExternalLimitErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ExternalLimitError";
  }
}

/** Why the limits of a connector changed. */
export type ExternalLimitChangeReason = "set" | "renew" | "clear" | "expire";

export type ExternalLimitListener = (
  connectorId: number,
  reason: ExternalLimitChangeReason,
) => void;

interface Entry {
  lease: ExternalLimitLease;
  timer: TimerHandle;
}

export class ExternalLimitStore {
  /** connectorId -> source -> entry. */
  private readonly entries = new Map<number, Map<string, Entry>>();
  private readonly listeners = new Set<ExternalLimitListener>();

  constructor(
    private readonly clock: SimClock,
    private readonly hasConnector: (connectorId: number) => boolean,
  ) {}

  /** Set (or replace) the limit of `source` on a connector. */
  set(request: ExternalLimitRequest): ExternalLimitLease {
    const { connectorId, source } = request;
    this.checkTarget(connectorId, source);
    const { maxPowerW, maxCurrentA } = request;
    if (maxPowerW === undefined && maxCurrentA === undefined) {
      throw invalid("maxPowerW or maxCurrentA is required");
    }
    checkAmount("maxPowerW", maxPowerW);
    checkAmount("maxCurrentA", maxCurrentA);
    const side = request.side ?? "grid";
    if (side !== "grid" && side !== "vehicle") {
      throw invalid('side must be "grid" or "vehicle"');
    }
    const perConnector = this.entries.get(connectorId);
    if (
      !perConnector?.has(source) &&
      (perConnector?.size ?? 0) >= MAX_SOURCES_PER_CONNECTOR
    ) {
      throw invalid(
        `at most ${MAX_SOURCES_PER_CONNECTOR} sources per connector`,
      );
    }
    const now = this.clock.now();
    const lease: ExternalLimitLease = {
      connectorId,
      source,
      ...(maxPowerW !== undefined ? { maxPowerW } : {}),
      ...(maxCurrentA !== undefined ? { maxCurrentA } : {}),
      side,
      setAt: now,
      validUntil: leaseEnd(request, now),
    };
    this.store(lease);
    this.notify(connectorId, "set");
    return { ...lease };
  }

  /** Extend the lease of an existing limit without changing the limit. */
  renew(
    connectorId: number,
    source: string,
    request: ExternalLimitLeaseRequest = {},
  ): ExternalLimitLease {
    this.checkTarget(connectorId, source);
    const entry = this.entries.get(connectorId)?.get(source);
    if (!entry) {
      throw new ExternalLimitError(
        "not_found",
        `no external limit of source ${source} on connector ${connectorId}`,
      );
    }
    const now = this.clock.now();
    const lease: ExternalLimitLease = {
      ...entry.lease,
      setAt: now,
      validUntil: leaseEnd(request, now),
    };
    this.store(lease);
    this.notify(connectorId, "renew");
    return { ...lease };
  }

  /** Remove the limit of `source` on a connector, or every source's when
   *  `source` is omitted. Returns how many limits were removed; clearing
   *  nothing is not an error (idempotent). */
  clear(connectorId: number, source?: string): number {
    if (source !== undefined) this.checkTarget(connectorId, source);
    else this.checkConnector(connectorId);
    const perConnector = this.entries.get(connectorId);
    if (!perConnector) return 0;
    const sources =
      source === undefined
        ? [...perConnector.keys()]
        : perConnector.has(source)
          ? [source]
          : [];
    for (const s of sources) this.drop(connectorId, s);
    if (sources.length > 0) this.notify(connectorId, "clear");
    return sources.length;
  }

  /** The active limits, of one connector or of all, ordered by connector
   *  then source. Copies: editing them changes nothing. */
  list(connectorId?: number): ExternalLimitLease[] {
    const now = this.clock.now();
    const out: ExternalLimitLease[] = [];
    const ids =
      connectorId === undefined
        ? [...this.entries.keys()].sort((a, b) => a - b)
        : [connectorId];
    for (const id of ids) {
      const perConnector = this.entries.get(id);
      if (!perConnector) continue;
      for (const s of [...perConnector.keys()].sort()) {
        const lease = perConnector.get(s)!.lease;
        if (lease.validUntil > now) out.push({ ...lease });
      }
    }
    return out;
  }

  /** The resolver's term for a connector; `undefined` with no active limit,
   *  so a connector without limits resolves exactly as before. */
  term(connectorId: number): ExternalTerm | undefined {
    const perConnector = this.entries.get(connectorId);
    if (!perConnector || perConnector.size === 0) return undefined;
    const now = this.clock.now();
    const limits: ExternalLimitValue[] = [];
    for (const { lease } of perConnector.values()) {
      // A timer may lag the clock by a tick: the lease, not the timer, is
      // the truth.
      if (lease.validUntil <= now) continue;
      limits.push({
        maxPowerW: lease.maxPowerW,
        maxCurrentA: lease.maxCurrentA,
        side: lease.side,
      });
    }
    return limits.length > 0 ? { limits } : undefined;
  }

  /** Called after every change of a connector's limits, including a lease
   *  running out. Returns the unsubscribe function. */
  onChange(listener: ExternalLimitListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Drop every limit and timer, silently (station teardown). */
  dispose(): void {
    for (const perConnector of this.entries.values()) {
      for (const { timer } of perConnector.values()) {
        this.clock.clearTimeout(timer);
      }
    }
    this.entries.clear();
    this.listeners.clear();
  }

  private store(lease: ExternalLimitLease): void {
    const { connectorId, source } = lease;
    let perConnector = this.entries.get(connectorId);
    if (!perConnector) {
      perConnector = new Map();
      this.entries.set(connectorId, perConnector);
    }
    const previous = perConnector.get(source);
    if (previous) this.clock.clearTimeout(previous.timer);
    const timer = this.clock.setTimeout(
      () => {
        if (this.entries.get(connectorId)?.get(source)?.lease !== lease) {
          return;
        }
        this.drop(connectorId, source);
        this.notify(connectorId, "expire");
      },
      Math.max(0, lease.validUntil - this.clock.now()),
    );
    unrefTimerHandle(timer);
    perConnector.set(source, { lease, timer });
  }

  private drop(connectorId: number, source: string): void {
    const perConnector = this.entries.get(connectorId);
    const entry = perConnector?.get(source);
    if (!perConnector || !entry) return;
    this.clock.clearTimeout(entry.timer);
    perConnector.delete(source);
    if (perConnector.size === 0) this.entries.delete(connectorId);
  }

  private notify(connectorId: number, reason: ExternalLimitChangeReason): void {
    for (const listener of [...this.listeners]) listener(connectorId, reason);
  }

  private checkConnector(connectorId: number): void {
    if (
      !Number.isInteger(connectorId) ||
      connectorId < 1 ||
      !this.hasConnector(connectorId)
    ) {
      throw invalid(`unknown connector ${connectorId}`);
    }
  }

  private checkTarget(connectorId: number, source: string): void {
    this.checkConnector(connectorId);
    if (typeof source !== "string" || !SOURCE_PATTERN.test(source)) {
      throw invalid("source must match [a-z0-9._-]{1,64}");
    }
  }
}

function invalid(message: string): ExternalLimitError {
  return new ExternalLimitError("invalid_params", message);
}

function checkAmount(name: string, value: number | undefined): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw invalid(`${name} must be a finite number >= 0`);
  }
}

/** The lease end for a request at `now`. */
function leaseEnd(request: ExternalLimitLeaseRequest, now: number): number {
  const { ttlMs, validUntil } = request;
  if (ttlMs !== undefined && validUntil !== undefined) {
    throw invalid("give ttlMs or validUntil, not both");
  }
  if (validUntil !== undefined) {
    if (
      typeof validUntil !== "number" ||
      !Number.isFinite(validUntil) ||
      validUntil <= now ||
      validUntil - now > MAX_TTL_MS
    ) {
      throw invalid(
        `validUntil must be after now and at most ${MAX_TTL_MS} ms ahead (simulation clock)`,
      );
    }
    return validUntil;
  }
  const ttl = ttlMs ?? DEFAULT_TTL_MS;
  if (
    typeof ttl !== "number" ||
    !Number.isFinite(ttl) ||
    ttl <= 0 ||
    ttl > MAX_TTL_MS
  ) {
    throw invalid(`ttlMs must be in (0, ${MAX_TTL_MS}]`);
  }
  return now + ttl;
}

/** What {@link externalLimitsOf} needs of a station. */
export interface ExternalLimitStation {
  readonly clock: SimClock;
  readonly connectors: ReadonlyMap<number, object>;
}

const stores = new WeakMap<ExternalLimitStation, ExternalLimitStore>();

/**
 * The external limit store of a station, created on first use on the
 * station's clock and bound to its connectors then. A station nobody sets a
 * limit on never has one, so its connectors resolve exactly as before. The
 * store lives as long as the station object; its lease timers are unref'd
 * and exist only while a lease does.
 */
export function externalLimitsOf(
  station: ExternalLimitStation,
): ExternalLimitStore {
  const existing = stores.get(station);
  if (existing) return existing;
  const connectors = new Map(station.connectors);
  const store = new ExternalLimitStore(station.clock, (id) =>
    connectors.has(id),
  );
  for (const [id, connector] of connectors) {
    setExternalLimitProvider(connector, () => store.term(id));
  }
  stores.set(station, store);
  return store;
}

/** The store of a station if one was ever created, without creating it: a
 *  read model (the daemon status) must not bind a store it does not need. */
export function peekExternalLimits(
  station: ExternalLimitStation,
): ExternalLimitStore | undefined {
  return stores.get(station);
}
