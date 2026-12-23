export const NETWORK_SIM_LIMITS = {
  maxRulesPerLayer: 32,
  maxSerializedBytes: 65_536,
  maxSnapshotDepth: 8,
  maxSnapshotNodes: 4_096,
  maxResolvedRules: 64,
  maxIdLength: 64,
  maxActions: 64,
  maxActionLength: 64,
  maxDelayMs: 120_000,
} as const;
