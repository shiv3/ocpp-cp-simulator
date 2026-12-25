import { isReservedCpId } from "../eventScopes";
import { MAX_GENERATED_CP_ID_LENGTH } from "@ocpp-cp-simulator/contracts/index";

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
export function assertNewCpId(
  cpId: string,
  existing: { has(cpId: string): boolean },
): void {
  if (existing.has(cpId)) throw new Error(`cpId already exists: ${cpId}`);
  if (cpId.length > MAX_GENERATED_CP_ID_LENGTH) {
    throw new InvalidCpIdError(
      `cpId is longer than ${MAX_GENERATED_CP_ID_LENGTH} characters`,
    );
  }
  if (isReservedCpId(cpId)) {
    throw new InvalidCpIdError(
      `cpId "${cpId}" is reserved for an event stream scope`,
    );
  }
}
