/**
 * The external electrical limits a station holds (docs/analyses/station-core.md,
 * slice `externalLimits`): per connector and source the limit and its lease,
 * as plain JSON. Absent while nothing is set. The slice is not stored: a lease
 * does not outlive its holder, so neither a restart nor a Reset keeps it. The
 * expiry of each lease is a station timer (`externalLimit:<connector>:<source>`),
 * so the slice alone says what is armed.
 *
 * Nothing in this directory may import anything outside it.
 */

export interface ExternalLimitLeaseValue {
  readonly connectorId: number;
  readonly source: string;
  readonly maxPowerW?: number;
  readonly maxCurrentA?: number;
  readonly side: "grid" | "vehicle";
  /** Simulation-clock epoch ms the limit was last set or renewed. */
  readonly setAt: number;
  /** Epoch ms the lease runs out; `null` for a fallback cap. */
  readonly validUntil: number | null;
  readonly onExpiry?: {
    readonly maxPowerW?: number;
    readonly maxCurrentA?: number;
  };
  readonly fallback?: true;
  /** The 2.x `chargingLimitSource` of the limit; absent: EMS. */
  readonly limitSource?: "EMS" | "SO" | "Other";
  /** The limit protects the grid (2.x `isGridCritical`). */
  readonly gridCritical?: boolean;
}

export interface ExternalLimitsState {
  /** By `<connectorId>:<source>`. */
  readonly leases: Readonly<Record<string, ExternalLimitLeaseValue>>;
}

export function leaseKey(connectorId: number, source: string): string {
  return `${connectorId}:${source}`;
}

export function leaseOf(
  state: ExternalLimitsState | undefined,
  connectorId: number,
  source: string,
): ExternalLimitLeaseValue | undefined {
  return state?.leases[leaseKey(connectorId, source)];
}

/** The leases of a connector, ordered by source. */
export function leasesOfConnector(
  state: ExternalLimitsState | undefined,
  connectorId: number,
): ExternalLimitLeaseValue[] {
  if (!state) return [];
  return Object.values(state.leases)
    .filter((l) => l.connectorId === connectorId)
    .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

/** The connectors that hold a lease, ascending. */
export function leasedConnectors(
  state: ExternalLimitsState | undefined,
): number[] {
  if (!state) return [];
  return [
    ...new Set(Object.values(state.leases).map((l) => l.connectorId)),
  ].sort((a, b) => a - b);
}

/** The slice with `lease` set (replacing the same connector and source). */
export function putLease(
  state: ExternalLimitsState | undefined,
  lease: ExternalLimitLeaseValue,
): ExternalLimitsState {
  return {
    leases: {
      ...state?.leases,
      [leaseKey(lease.connectorId, lease.source)]: lease,
    },
  };
}

/** The slice without the lease; absent once it holds none. */
export function removeLease(
  state: ExternalLimitsState | undefined,
  connectorId: number,
  source: string,
): ExternalLimitsState | undefined {
  if (!state) return undefined;
  const { [leaseKey(connectorId, source)]: _gone, ...rest } = state.leases;
  return Object.keys(rest).length > 0 ? { leases: rest } : undefined;
}
