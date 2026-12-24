/**
 * Network simulation types the charge point carries. The validators, limits
 * and the pipeline that applies them live in infrastructure/transport/network-sim.
 */

/** Why a socket closed, as the network-sim pipeline records it. */
export type CloseCause = "network" | "simulated" | "manual" | "internal";

export interface GenerationToken {
  readonly gen: number;
  readonly closeCause: CloseCause | null;
}

export interface LatencyRule {
  type: "latency";
  direction?: "upstream" | "downstream" | "both";
  match?: { actions: string[] };
  delayMs: number;
  jitterMs?: number;
}

export interface ManualDisconnectRule {
  type: "manual-disconnect";
  reconnectDelayMs: number;
}

export interface PeriodicDisconnectRule {
  type: "periodic-disconnect";
  intervalMs: number;
  intervalJitterMs?: number;
  reconnectDelayMs: number;
}

/**
 * Loses a frame on the wire (#239). The sender believes the frame was written;
 * the receiver never sees it. `probability` is in [0, 1].
 */
export interface DropRule {
  type: "drop";
  direction?: "upstream" | "downstream" | "both";
  match?: { actions: string[] };
  probability: number;
}

/**
 * Delivers a frame twice, back to back (#239). `probability` is in [0, 1].
 * A frame a drop rule loses is not duplicated.
 */
export interface DuplicateRule {
  type: "duplicate";
  direction?: "upstream" | "downstream" | "both";
  match?: { actions: string[] };
  probability: number;
}

export type NetworkSimRule =
  | LatencyRule
  | ManualDisconnectRule
  | PeriodicDisconnectRule
  | DropRule
  | DuplicateRule;

export interface ResolvedNetworkSimConfig {
  enabled: boolean;
  seed: number;
  rules: Record<string, NetworkSimRule>;
}
