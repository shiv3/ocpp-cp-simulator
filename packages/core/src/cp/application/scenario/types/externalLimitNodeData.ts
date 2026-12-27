import type { BaseNodeData } from "./nodeData";

/**
 * External Limit Node Data (#931, 1.17) — sets or clears an external
 * electrical limit on the station, as `electrical.limit.set` / `.clear` do: a
 * site energy system's cap on a connector, with a lease on the station clock.
 * With `SmartChargingCtrlr.ExternalControlSignalsEnabled` the station reports
 * it (K11-K13). A request the limit store refuses fails the run.
 */
export type ExternalLimitNodeData = BaseNodeData & {
  action: "set" | "clear";
  /** Default: the scenario's connector. */
  connectorId?: number;
  /** Owner of the limit, `[a-z0-9._-]{1,64}`; required for `set`; `clear`
   *  without it removes every source's limit. */
  source?: string;
  maxPowerW?: number;
  maxCurrentA?: number;
  side?: "grid" | "vehicle";
  /** Lease length in ms (default 60000). */
  ttlMs?: number;
  /** OCPP 2.x `chargingLimitSource` (default EMS; never CSO). */
  limitSource?: "EMS" | "SO" | "Other";
  gridCritical?: boolean;
};
