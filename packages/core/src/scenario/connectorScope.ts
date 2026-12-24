/**
 * Connector / EVSE scope of an assertion or a `csmsCallTrigger` wait.
 *
 * Without a scope both are station-wide, as before: every frame of the
 * station counts, whichever connector it is about. With a scope only a
 * message whose payload names that connector or EVSE counts; a message that
 * names none (a station-wide Reset, a connector-0 StatusNotification in 1.6
 * when the scope is connector 1) does not.
 *
 * Where a payload names them:
 * - `connectorId`: `payload.connectorId` (1.6 and 2.x) or
 *   `payload.evse.connectorId` (2.x `EVSEType`);
 * - `evseId`: `payload.evseId` (2.x) or `payload.evse.id` (2.x `EVSEType`).
 * With both given, both must match.
 */
export type ConnectorScope = {
  connectorId?: number;
  evseId?: number;
};

/** The scope `holder` declares, or `undefined` when it names neither. */
export function connectorScopeOf(holder: {
  connectorId?: unknown;
  evseId?: unknown;
}): ConnectorScope | undefined {
  const scope: ConnectorScope = {};
  if (holder.connectorId !== undefined) {
    scope.connectorId = holder.connectorId as number;
  }
  if (holder.evseId !== undefined) scope.evseId = holder.evseId as number;
  return Object.keys(scope).length > 0 ? scope : undefined;
}

/** Why a declared scope cannot be used, or `undefined` when it can. */
export function connectorScopeProblem(
  scope: ConnectorScope,
): string | undefined {
  for (const key of ["connectorId", "evseId"] as const) {
    const value = scope[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      return `${key} must be a non-negative integer, got ${JSON.stringify(value)}`;
    }
  }
  return undefined;
}

/** True when `payload` names the connector / EVSE of `scope`. */
export function payloadInConnectorScope(
  scope: ConnectorScope,
  payload: unknown,
): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const p = payload as {
    connectorId?: unknown;
    evseId?: unknown;
    evse?: { id?: unknown; connectorId?: unknown } | null;
  };
  const evse = typeof p.evse === "object" && p.evse !== null ? p.evse : {};
  if (
    scope.connectorId !== undefined &&
    p.connectorId !== scope.connectorId &&
    evse.connectorId !== scope.connectorId
  ) {
    return false;
  }
  if (
    scope.evseId !== undefined &&
    p.evseId !== scope.evseId &&
    evse.id !== scope.evseId
  ) {
    return false;
  }
  return true;
}

/** " on connector 1", " on EVSE 2", " on EVSE 1 connector 2", or "". */
export function describeConnectorScope(
  scope: ConnectorScope | undefined,
): string {
  if (!scope) return "";
  const parts: string[] = [];
  if (scope.evseId !== undefined) parts.push(`EVSE ${scope.evseId}`);
  if (scope.connectorId !== undefined) {
    parts.push(`connector ${scope.connectorId}`);
  }
  return ` on ${parts.join(" ")}`;
}
