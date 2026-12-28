import {
  registryCpToWire,
  type StatusWire,
  type SubscribeResult,
} from "@ocpp-cp-simulator/contracts/index";
import { isFixedEventScope } from "./authz";
import { SUMMARIES_EVENTS_SCOPE } from "./eventScopes";
import type { RegistryChargePointService } from "./RegistryChargePointService";
import type { RegistryEventBridge } from "./registryEvents";
import { snapshotToFullCp, snapshotToWireStatus } from "./rpc/wireSnapshot";

/**
 * What the ack of `events.subscribe` carries beside the joined scope.
 *
 * `full`, the default, always has every station in `cps`: older clients
 * refresh their registry cache from it whatever the scope. `scope` has what
 * the scope is about, so that following a few of thousands of stations does
 * not cost a list of all of them each time.
 */
export async function captureSubscribeSnapshot(
  deps: {
    readonly chargePointService: RegistryChargePointService;
    readonly registryEvents: RegistryEventBridge | null;
  },
  scope: string,
  asked: "full" | "scope",
): Promise<SubscribeResult> {
  if (scope === SUMMARIES_EVENTS_SCOPE) {
    const summaries = deps.registryEvents?.summariesSnapshot() ?? [];
    return { subscribed: [scope], snapshot: { cps: [], perCp: {}, summaries } };
  }
  const everyStation = scope === "*" || scope === "registry";
  const oneStation = !isFixedEventScope(scope);
  // The per-connector work of `perCp` only where the scope is about stations.
  const inPerCp =
    oneStation || scope === "*" || (everyStation && asked === "full");

  const service = deps.chargePointService;
  const snapshots =
    asked === "scope" && !everyStation
      ? oneStation
        ? [await service.getChargePoint(scope)].filter((s) => s !== null)
        : []
      : await service.listChargePoints();
  const perCp: Record<string, StatusWire> = {};
  if (inPerCp) {
    for (const snapshot of snapshots) {
      if (oneStation && snapshot.id !== scope) continue;
      perCp[snapshot.id] = snapshotToWireStatus(snapshot);
    }
  }
  return {
    subscribed: [scope],
    snapshot: {
      cps: snapshots.map((s) => registryCpToWire(snapshotToFullCp(s))),
      perCp,
    },
  };
}
