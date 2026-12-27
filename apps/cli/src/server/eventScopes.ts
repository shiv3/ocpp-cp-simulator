/**
 * Socket.IO subscription scopes that are not a charge point id. A charge
 * point's events go to the room named by its id, in the same namespace as
 * these, so none of these names can be a charge point id.
 */
export const CONFIG_EVENTS_SCOPE = "config";
export const SCENARIO_DEFINITIONS_EVENTS_SCOPE = "scenario-definitions";
export const FILE_RELOAD_EVENTS_SCOPE = "file-reload";
/** Only the start and the end of every charge point's transactions. */
export const TRANSACTIONS_EVENTS_SCOPE = "transactions";
/** What a list shows of every charge point, a few times a second at most. */
export const SUMMARIES_EVENTS_SCOPE = "summaries";

const RESERVED_CP_IDS: ReadonlySet<string> = new Set([
  "*",
  "registry",
  CONFIG_EVENTS_SCOPE,
  SCENARIO_DEFINITIONS_EVENTS_SCOPE,
  FILE_RELOAD_EVENTS_SCOPE,
  TRANSACTIONS_EVENTS_SCOPE,
  SUMMARIES_EVENTS_SCOPE,
  // The web console stores its scenario library under this pseudo cpId.
  "__library__",
]);

/** Whether `cpId` is one of the reserved scope names. */
export function isReservedCpId(cpId: string): boolean {
  return RESERVED_CP_IDS.has(cpId);
}

/** Why `cpId` cannot name a new charge point, or undefined when it can. */
export function reservedCpIdRejection(cpId: string): string | undefined {
  return RESERVED_CP_IDS.has(cpId)
    ? `cpId "${cpId}" is reserved (an event subscription scope)`
    : undefined;
}
