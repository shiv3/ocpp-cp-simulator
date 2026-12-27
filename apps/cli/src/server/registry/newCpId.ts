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

/** `host[:port]/path` of a CSMS URL: no scheme, credentials or query. */
function csmsKey(wsUrl: string): string {
  try {
    const url = new URL(wsUrl);
    return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return wsUrl;
  }
}

/**
 * The creation checks of a new station: a fresh, valid id (throws), and a
 * warning, never a refusal, when another station of this process already uses
 * the same wire identity on the same CSMS URL: the CSMS sees two stations with
 * one name, which is almost always a mistake. The message names ids and the
 * CSMS host only, no credentials.
 */
export function assertNewStation(
  init: { cpId: string; wsUrl: string; ocppIdentity?: string },
  existing: ReadonlyMap<
    string,
    { getInit(): { cpId: string; wsUrl: string; ocppIdentity?: string } }
  >,
): void {
  assertNewCpId(init.cpId, existing);
  const identity = init.ocppIdentity ?? init.cpId;
  const csms = csmsKey(init.wsUrl);
  for (const other of existing.values()) {
    const o = other.getInit();
    if ((o.ocppIdentity ?? o.cpId) !== identity) continue;
    if (csmsKey(o.wsUrl) !== csms) continue;
    process.stderr.write(
      `[CPRegistry] Warning: ${init.cpId} and ${o.cpId} use the wire identity "${identity}" on the same CSMS (${csms.split("/")[0]}); the CSMS will see two stations with one name\n`,
    );
  }
}
