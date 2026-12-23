import { MAX_GENERATED_CP_ID_LENGTH } from "@ocpp-cp-simulator/contracts/index";

/**
 * Socket.io room names the event stream uses for its own scopes
 * (`events.subscribe`). A charge point's events go to the room named after
 * its id, so a station called `registry` would send its log lines and meter
 * values to every registry subscriber, and a subscribe to that scope could
 * not tell the two apart.
 */
export const RESERVED_CP_IDS: ReadonlySet<string> = new Set([
  "*",
  "registry",
  "config",
  "scenario-definitions",
  "file-reload",
]);

/** Thrown for an id a new charge point cannot take. */
export class InvalidCpIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidCpIdError";
  }
}

/**
 * Refuse an id a NEW charge point cannot have: longer than the `cpId` the
 * event envelope carries (every live event of such a station failed to
 * validate and was dropped), or a reserved room name. Only creation checks
 * this; a station already stored under such an id keeps working as before.
 */
export function assertNewCpId(cpId: string): void {
  if (cpId.length > MAX_GENERATED_CP_ID_LENGTH) {
    throw new InvalidCpIdError(
      `cpId is longer than ${MAX_GENERATED_CP_ID_LENGTH} characters`,
    );
  }
  if (RESERVED_CP_IDS.has(cpId)) {
    throw new InvalidCpIdError(
      `cpId "${cpId}" is reserved for an event stream scope`,
    );
  }
}
