/**
 * Deterministic multi-station load management benchmark (#1161).
 *
 * The benchmark exercises an external CSMS / LMS; it is not an LMS. A seeded
 * {@link LoadBenchmarkSpec} becomes a {@link LoadBenchmarkPlan} (who plugs in
 * where and when), the plan becomes scenarios, and a run's timestamped
 * {@link LoadSample}s are judged against the plan's physical bounds.
 *
 * Nothing in this folder reads a wall clock or an unseeded random source:
 * times are seconds from the start of the run, so the same spec always gives
 * the same plan, scenarios and bounds.
 */

/** A change of the site supply limit at a time from the run start. */
export interface SupplyChange {
  readonly atSeconds: number;
  readonly limitA: number;
}

export interface LoadBenchmarkSpec {
  /** Same seed, same plan. */
  readonly seed: string | number;
  /** Charge points, `CP-001`...; one connector each. 1 to 200. */
  readonly stations: number;
  /** Length of the run in seconds. */
  readonly horizonSeconds: number;
  /** Phase-to-neutral volts; default 230. */
  readonly voltageV?: number;
  readonly supply: {
    /**
     * The site supply limit per phase in amperes (for example 32), in force
     * from the start.
     */
    readonly limitA: number;
    /** Explicit changes, applied in `atSeconds` order. */
    readonly changes?: readonly SupplyChange[];
    /**
     * Seeded changes added to `changes`: `count` limits drawn uniformly from
     * `minA`..`maxA` at seeded times inside the horizon.
     */
    readonly randomChanges?: {
      readonly count: number;
      readonly minA: number;
      readonly maxA: number;
    };
  };
  /** Per charge point hardware cap per phase in amperes; default 32. */
  readonly stationMaxCurrentA?: number;
  readonly arrivals?: {
    /** Seeded gap between a departure and the next arrival; default 30..300. */
    readonly minGapSeconds?: number;
    readonly maxGapSeconds?: number;
    /** Plugged-in time of a visit; default 300..1800. */
    readonly minStaySeconds?: number;
    readonly maxStaySeconds?: number;
  };
  readonly vehicles?: {
    /** Share of three-phase vehicles, 0..1; default 0.5. */
    readonly threePhaseShare?: number;
    /** Vehicle ceiling per phase in amperes, drawn from this list; default 16, 32. */
    readonly maxCurrentA?: readonly number[];
    /** Number of priority levels, 1 (lowest)..n (highest); default 3. */
    readonly priorityLevels?: number;
    /** Share of visits that unplug and re-plug the same vehicle once; default 0.2. */
    readonly reconnectShare?: number;
    /** Seconds the cable stays out in a reconnect; default 10..60 seeded. */
    readonly minReconnectGapSeconds?: number;
    readonly maxReconnectGapSeconds?: number;
  };
}

/** One plug-in of one vehicle. A reconnect is a second visit of the same vehicle. */
export interface PlannedSession {
  readonly id: string;
  readonly cpId: string;
  readonly connectorId: number;
  readonly vehicleId: string;
  /** Seconds from the run start the cable goes in. */
  readonly arriveAtSeconds: number;
  /** Seconds from the run start the cable comes out. */
  readonly departAtSeconds: number;
  readonly phases: 1 | 3;
  /** The vehicle's own ceiling per phase. */
  readonly vehicleMaxCurrentA: number;
  /** 1 (lowest) to the number of priority levels. Carried by the idTag. */
  readonly priority: number;
  readonly idTag: string;
  /** True when this visit continues the previous one of the same vehicle. */
  readonly reconnect: boolean;
}

export interface LoadBenchmarkPlan {
  readonly spec: NormalizedSpec;
  /** The station's supply phase a single-phase vehicle draws from, 1..3. */
  readonly stationPhase: Readonly<Record<string, 1 | 2 | 3>>;
  readonly sessions: readonly PlannedSession[];
  /** The supply limit timeline, sorted, first entry at 0. */
  readonly supply: readonly SupplyChange[];
}

export interface NormalizedSpec {
  readonly seed: string | number;
  readonly stations: number;
  readonly horizonSeconds: number;
  readonly voltageV: number;
  readonly stationMaxCurrentA: number;
  readonly priorityLevels: number;
}

/** One reading of one connector, timestamped on the run's own clock. */
export interface LoadSample {
  /** Seconds from the run start, from the virtual or scaled run clock. */
  readonly atSeconds: number;
  readonly cpId: string;
  readonly connectorId: number;
  /** What the charge point offers the vehicle now. */
  readonly offeredW: number;
  /** What the vehicle draws now. */
  readonly actualW: number;
  /** Line current of `actualW`. */
  readonly actualCurrentA: number;
  readonly phases: 1 | 3;
  /** True while a transaction runs on the connector. */
  readonly inTransaction: boolean;
}

export type ViolationKind =
  | "no-session-power"
  | "above-vehicle-ceiling"
  | "above-offer"
  | "above-supply-phase";

export interface Violation {
  readonly kind: ViolationKind;
  readonly atSeconds: number;
  readonly cpId?: string;
  readonly phase?: 1 | 2 | 3;
  readonly detail: string;
}
