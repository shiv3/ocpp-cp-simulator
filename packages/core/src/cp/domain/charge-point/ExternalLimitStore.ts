import { type SimClock } from "../../shared/clock";
import {
  leaseOf,
  leasedConnectors,
  leasesOfConnector,
  putLease,
  removeLease,
  type ExternalLimitLeaseValue,
} from "../../../station-kernel/externalLimits";
import { timersOf, type StationTimers } from "../services/StationTimers";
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
 *   A controller that wants to keep its cap renews before then. A limit set
 *   with `onExpiry` falls back to that cap instead, which then holds until
 *   cleared (D5: a controller that dies leaves a safe cap, by choice).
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

/**
 * What kind of external system set a limit, as OCPP 2.x reports it
 * (`ChargingLimitSourceEnumType` without `CSO`: an external limit is never
 * the operator's, K11.FR.05, K12.FR.04). Only the 2.x reporting reads it.
 */
export type ExternalLimitKind = "EMS" | "SO" | "Other";
export const EXTERNAL_LIMIT_KINDS: readonly ExternalLimitKind[] = [
  "EMS",
  "SO",
  "Other",
];
/** The kind of a limit set without `limitSource`. */
export const DEFAULT_LIMIT_KIND: ExternalLimitKind = "EMS";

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
  /** The cap that holds once the lease runs out, until cleared; absent: the
   *  limit falls away. Same side as the limit. */
  onExpiry?: ExternalLimitFallback;
  /** Default {@link DEFAULT_LIMIT_KIND}. */
  limitSource?: ExternalLimitKind;
  /** The limit protects the grid (2.x `isGridCritical`). */
  gridCritical?: boolean;
}

/** A fallback cap (`onExpiry`): at least one of the two. */
export interface ExternalLimitFallback {
  maxPowerW?: number;
  maxCurrentA?: number;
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
  /** Simulation-clock epoch ms the lease runs out; `null` for a fallback
   *  cap, which holds until cleared. */
  validUntil: number | null;
  /** The fallback the lease turns into when it runs out. */
  onExpiry?: ExternalLimitFallback;
  /** `true` once the lease ran out and its `onExpiry` cap holds. */
  fallback?: true;
  /** Absent: {@link DEFAULT_LIMIT_KIND}. */
  limitSource?: ExternalLimitKind;
  gridCritical?: boolean;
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

const TIMER_KIND = "externalLimit";

/** The fallback lease a lease with `onExpiry` turns into at `now`. */
function fallbackOf(
  lease: ExternalLimitLease,
  now: number,
): ExternalLimitLease {
  const { maxPowerW, maxCurrentA } = lease.onExpiry!;
  return {
    connectorId: lease.connectorId,
    source: lease.source,
    ...(maxPowerW !== undefined ? { maxPowerW } : {}),
    ...(maxCurrentA !== undefined ? { maxCurrentA } : {}),
    side: lease.side,
    setAt: now,
    validUntil: null,
    fallback: true,
    ...(lease.limitSource !== undefined
      ? { limitSource: lease.limitSource }
      : {}),
    ...(lease.gridCritical !== undefined
      ? { gridCritical: lease.gridCritical }
      : {}),
  };
}

/** What a stored lease means at `now`: itself, its fallback once it ran out,
 *  or nothing. A timer may lag the clock by a tick: the lease, not the
 *  timer, is the truth. */
function currentOf(
  lease: ExternalLimitLease,
  now: number,
): ExternalLimitLease | undefined {
  if (lease.validUntil === null || lease.validUntil > now) return lease;
  return lease.onExpiry ? fallbackOf(lease, lease.validUntil) : undefined;
}

export class ExternalLimitStore {
  private readonly listeners = new Set<ExternalLimitListener>();

  /** The leases live in the `externalLimits` slice of the station's state
   *  and each lease's expiry is a timer of `timers`. */
  constructor(
    private readonly clock: SimClock,
    private readonly timers: StationTimers,
    private readonly hasConnector: (connectorId: number) => boolean,
  ) {
    timers.register(TIMER_KIND, (key) => this.expire(key));
  }

  private get leases() {
    return this.timers.station.get("externalLimits");
  }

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
    const onExpiry = checkFallback(request.onExpiry);
    const side = request.side ?? "grid";
    if (side !== "grid" && side !== "vehicle") {
      throw invalid('side must be "grid" or "vehicle"');
    }
    const { limitSource } = request;
    if (
      limitSource !== undefined &&
      !EXTERNAL_LIMIT_KINDS.includes(limitSource)
    ) {
      throw invalid(
        "limitSource must be EMS, SO or Other (an external limit is never CSO)",
      );
    }
    const { gridCritical } = request;
    if (gridCritical !== undefined && typeof gridCritical !== "boolean") {
      throw invalid("gridCritical must be a boolean");
    }
    if (
      !leaseOf(this.leases, connectorId, source) &&
      leasesOfConnector(this.leases, connectorId).length >=
        MAX_SOURCES_PER_CONNECTOR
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
      ...(onExpiry ? { onExpiry } : {}),
      ...(limitSource !== undefined ? { limitSource } : {}),
      ...(gridCritical !== undefined ? { gridCritical } : {}),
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
    const entry = leaseOf(this.leases, connectorId, source);
    if (!entry) {
      throw new ExternalLimitError(
        "not_found",
        `no external limit of source ${source} on connector ${connectorId}`,
      );
    }
    const now = this.clock.now();
    const { validUntil } = entry;
    if (validUntil === null || validUntil <= now) {
      throw invalid(
        `the lease of source ${source} on connector ${connectorId} ran out; set the limit again`,
      );
    }
    const lease: ExternalLimitLease = {
      ...entry,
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
    const sources =
      source === undefined
        ? leasesOfConnector(this.leases, connectorId).map((l) => l.source)
        : leaseOf(this.leases, connectorId, source)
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
      connectorId === undefined ? leasedConnectors(this.leases) : [connectorId];
    for (const id of ids) {
      for (const stored of leasesOfConnector(this.leases, id)) {
        const lease = currentOf(stored, now);
        if (lease) out.push({ ...lease });
      }
    }
    return out;
  }

  /** The resolver's term for a connector; `undefined` with no active limit,
   *  so a connector without limits resolves exactly as before. */
  term(connectorId: number): ExternalTerm | undefined {
    const stored = leasesOfConnector(this.leases, connectorId);
    if (stored.length === 0) return undefined;
    const now = this.clock.now();
    const limits: ExternalLimitValue[] = [];
    let until = Infinity;
    for (const entry of stored) {
      const lease = currentOf(entry, now);
      if (!lease) continue;
      if (lease.validUntil !== null) until = Math.min(until, lease.validUntil);
      limits.push({
        maxPowerW: lease.maxPowerW,
        maxCurrentA: lease.maxCurrentA,
        side: lease.side,
      });
    }
    if (limits.length === 0) return undefined;
    return until === Infinity ? { limits } : { limits, until };
  }

  /** Called after every change of a connector's limits, including a lease
   *  running out. Returns the unsubscribe function. */
  onChange(listener: ExternalLimitListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Drop every limit and timer, silently (station teardown). */
  dispose(): void {
    this.timers.cancelKind(TIMER_KIND);
    this.timers.station.put("externalLimits", undefined);
    this.listeners.clear();
  }

  private store(lease: ExternalLimitLeaseValue): void {
    const { connectorId, source, validUntil } = lease;
    const name = timerName(connectorId, source);
    this.timers.station.put("externalLimits", putLease(this.leases, lease));
    if (validUntil === null) {
      this.timers.cancel(name);
      return;
    }
    this.timers.arm(name, Math.max(0, validUntil - this.clock.now()), {
      unref: true,
    });
  }

  private drop(connectorId: number, source: string): void {
    this.timers.cancel(timerName(connectorId, source));
    this.timers.station.put(
      "externalLimits",
      removeLease(this.leases, connectorId, source),
    );
  }

  /** The lease of `<connectorId>:<source>` ran out. */
  private expire(key: string): void {
    const i = key.indexOf(":");
    const connectorId = Number(key.slice(0, i));
    const source = key.slice(i + 1);
    const lease = leaseOf(this.leases, connectorId, source);
    if (!lease || lease.validUntil === null) return;
    if (lease.onExpiry) this.store(fallbackOf(lease, lease.validUntil));
    else this.drop(connectorId, source);
    this.notify(connectorId, "expire");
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

function timerName(connectorId: number, source: string): string {
  return `${TIMER_KIND}:${connectorId}:${source}`;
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

function checkFallback(
  fallback: ExternalLimitFallback | undefined,
): ExternalLimitFallback | undefined {
  if (fallback === undefined) return undefined;
  if (typeof fallback !== "object" || fallback === null) {
    throw invalid("onExpiry must be an object");
  }
  const { maxPowerW, maxCurrentA } = fallback;
  if (maxPowerW === undefined && maxCurrentA === undefined) {
    throw invalid("onExpiry needs maxPowerW or maxCurrentA");
  }
  checkAmount("onExpiry.maxPowerW", maxPowerW);
  checkAmount("onExpiry.maxCurrentA", maxCurrentA);
  return {
    ...(maxPowerW !== undefined ? { maxPowerW } : {}),
    ...(maxCurrentA !== undefined ? { maxCurrentA } : {}),
  };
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
  /** The station's timers; a stand-in without gets its own. */
  readonly timers?: StationTimers;
  readonly connectors: ReadonlyMap<number, object>;
}

const stores = new WeakMap<ExternalLimitStation, ExternalLimitStore>();
/** Waiting {@link whenExternalLimits} callbacks of a station without a store. */
const waiting = new WeakMap<
  ExternalLimitStation,
  ((store: ExternalLimitStore) => void)[]
>();

/**
 * Run `callback` with the station's store once it exists: now if it does,
 * else when the first limit creates it. A protocol layer attaches its
 * reporting this way without creating a store on a station nobody limits.
 */
export function whenExternalLimits(
  station: ExternalLimitStation,
  callback: (store: ExternalLimitStore) => void,
): void {
  const existing = stores.get(station);
  if (existing) {
    callback(existing);
    return;
  }
  const list = waiting.get(station) ?? [];
  list.push(callback);
  waiting.set(station, list);
}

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
  const store = new ExternalLimitStore(station.clock, timersOf(station), (id) =>
    connectors.has(id),
  );
  for (const [id, connector] of connectors) {
    setExternalLimitProvider(connector, () => store.term(id));
  }
  stores.set(station, store);
  const callbacks = waiting.get(station) ?? [];
  waiting.delete(station);
  for (const callback of callbacks) callback(store);
  return store;
}

/** The store of a station if one was ever created, without creating it: a
 *  read model (the daemon status) must not bind a store it does not need. */
export function peekExternalLimits(
  station: ExternalLimitStation,
): ExternalLimitStore | undefined {
  return stores.get(station);
}
