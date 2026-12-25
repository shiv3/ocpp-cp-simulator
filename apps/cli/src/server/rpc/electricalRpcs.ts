import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import type { Params, Result } from "@ocpp-cp-simulator/contracts/index";
import {
  ExternalLimitError,
  peekExternalLimits,
  type ExternalLimitStore,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/ExternalLimitStore";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { RuntimeSocketIoDeps } from "../socketServer";
import {
  effectiveLimitOf,
  electricalSnapshotOf,
  externalLimitsWithEvents,
  limitToWire,
} from "../../service/electricalLimits";

// #931: `electrical.limit.*`, external electrical limits with leases. The
// limit store lives with the station (core `ExternalLimitStore`); these
// handlers only resolve the charge point, call the store and read the
// effective bound back from the connector's operating point.

type ElectricalCall =
  | { method: "electrical.limit.set"; params: Params<"electrical.limit.set"> }
  | {
      method: "electrical.limit.renew";
      params: Params<"electrical.limit.renew">;
    }
  | {
      method: "electrical.limit.clear";
      params: Params<"electrical.limit.clear">;
    }
  | { method: "electrical.limit.get"; params: Params<"electrical.limit.get"> }
  | { method: "electrical.snapshot"; params: Params<"electrical.snapshot"> };

function chargePointOf(deps: RuntimeSocketIoDeps, cpId: string): ChargePoint {
  const service = deps.registry.get(cpId);
  if (!service) throw new RpcFailure("not_found", "");
  return service.chargePoint;
}

/** The store, created (and its event bound) only by a call that writes: a
 *  read must not give a station a store it does not need. */
function writableStore(
  deps: RuntimeSocketIoDeps,
  cpId: string,
  chargePoint: ChargePoint,
): ExternalLimitStore {
  return externalLimitsWithEvents(chargePoint, (data) =>
    deps.bus.publish(cpId, { event: "electrical_limit", data }),
  );
}

function connectorOrFail(chargePoint: ChargePoint, connectorId: number): void {
  if (!chargePoint.getConnector(connectorId)) {
    throw new RpcFailure("not_found", `connector ${connectorId}`);
  }
}

function storeCall<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ExternalLimitError) {
      throw new RpcFailure(err.code, err.message);
    }
    throw err;
  }
}

export function electricalLimitRpc(
  deps: RuntimeSocketIoDeps,
  call: ElectricalCall,
):
  | Result<"electrical.limit.set">
  | Result<"electrical.limit.clear">
  | Result<"electrical.limit.get">
  | Result<"electrical.snapshot"> {
  const { cpId } = call.params;
  const chargePoint = chargePointOf(deps, cpId);
  switch (call.method) {
    case "electrical.limit.set": {
      const { cpId: _cpId, ...request } = call.params;
      connectorOrFail(chargePoint, request.connectorId);
      const store = writableStore(deps, cpId, chargePoint);
      const limit = storeCall(() => store.set(request));
      return {
        limit: limitToWire(limit),
        effective: effectiveLimitOf(chargePoint, request.connectorId),
      };
    }
    case "electrical.limit.renew": {
      const { connectorId, source, ttlMs, validUntil } = call.params;
      connectorOrFail(chargePoint, connectorId);
      const store = writableStore(deps, cpId, chargePoint);
      const limit = storeCall(() =>
        store.renew(connectorId, source, { ttlMs, validUntil }),
      );
      return {
        limit: limitToWire(limit),
        effective: effectiveLimitOf(chargePoint, connectorId),
      };
    }
    case "electrical.limit.clear": {
      const { connectorId, source } = call.params;
      connectorOrFail(chargePoint, connectorId);
      const store = writableStore(deps, cpId, chargePoint);
      const cleared = storeCall(() => store.clear(connectorId, source));
      return {
        cleared,
        effective: effectiveLimitOf(chargePoint, connectorId),
      };
    }
    case "electrical.limit.get": {
      const { connectorId } = call.params;
      if (connectorId !== undefined) connectorOrFail(chargePoint, connectorId);
      const ids =
        connectorId !== undefined
          ? [connectorId]
          : [...chargePoint.connectors.keys()].sort((a, b) => a - b);
      return {
        limits: (peekExternalLimits(chargePoint)?.list(connectorId) ?? []).map(
          limitToWire,
        ),
        connectors: ids.map((id) => effectiveLimitOf(chargePoint, id)),
      };
    }
    case "electrical.snapshot": {
      const { connectorId } = call.params;
      if (connectorId !== undefined) connectorOrFail(chargePoint, connectorId);
      const ids =
        connectorId !== undefined
          ? [connectorId]
          : [...chargePoint.connectors.keys()].sort((a, b) => a - b);
      return {
        version: 1,
        cpId,
        at: chargePoint.clock.now(),
        connectors: ids.flatMap((id) => {
          const snapshot = electricalSnapshotOf(chargePoint, id);
          return snapshot ? [snapshot] : [];
        }),
      };
    }
  }
}
