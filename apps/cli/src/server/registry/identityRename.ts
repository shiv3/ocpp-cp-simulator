// #924: renaming a charge point identity. Split out of CPRegistry (#877):
// the registry keeps `renameIdentity` as a thin delegate and wires
// `identityTaken` / `scheduleIdentityRename` into each service it builds.

import { buildBaseUrl, type CLIChargePointService } from "../../service";
import type { ChargePointInitOptions } from "../../types";
import {
  chargePointIdentityRejection,
  PENDING_IDENTITY_OVERRIDE,
  type IdentityRenameHost,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/chargePointIdentity";
import {
  restoreStoredOverrides,
  storedOverrides,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/configurationChangeInterceptors";
import type { ScenarioRunRepository } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioRunRepository";
import type { ChargingSessionRepository } from "@ocpp-cp-simulator/core/cp/domain/persistence/ChargingSessionRepository";
import {
  InMemoryScenarioRepository,
  type ScenarioRepository,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioRepository";
import type { RegistryMembershipEvent } from "../CPRegistry";
import { renameChargePointRows } from "../renameChargePointRows";
import type { RestoreContext } from "./restore";
import { isReservedCpId } from "../eventScopes";

/** The `charge_points` URL columns a rename rewrites (#924). */
interface StoredUrls {
  wsUrl: string;
  centralSystemUrl: string | null;
  supervisionUrls: string | null;
}

/** What the identity rename needs from the registry that owns it. */
export interface IdentityRenameContext extends Omit<
  RestoreContext,
  "instantiate"
> {
  readonly scenarioRuns: ScenarioRunRepository;
  readonly chargingSessions: ChargingSessionRepository;
  readonly scenarioDefinitions: ScenarioRepository;
  prepareInit(init: ChargePointInitOptions): ChargePointInitOptions;
  instantiate(
    init: ChargePointInitOptions,
    opts?: {
      engineState?: ReturnType<CLIChargePointService["engineStateSnapshot"]>;
      configurationOverrides?: { key: string; value: string }[];
    },
  ): CLIChargePointService;
  notifyRegistryMembership(event: RegistryMembershipEvent): void;
  notifyInitChange(): void;
}

/** Whether `id` belongs to a charge point of this simulator, live or
 *  stored (#924). */
export function identityTaken(ctx: IdentityRenameContext, id: string): boolean {
  if (ctx.services.has(id) || isReservedCpId(id)) return true;
  const row = ctx.database?.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM charge_points WHERE cp_id = ?",
    [id],
  );
  return (row?.n ?? 0) > 0;
}

/**
 * #924: a simulator restart is a reboot of every charge point, so an
 * identity a CSMS changed and nobody applied yet is applied before the
 * rows are read. The value is checked again here (valid, not used by
 * another stored charge point); one that fails is dropped with a warning
 * and the charge point keeps its identity.
 */
export function applyPendingIdentitiesFromDatabase(
  ctx: IdentityRenameContext,
): void {
  const database = ctx.database;
  if (!database) return;
  let pending: { cp_id: string; value: string }[];
  try {
    pending = database.all<{ cp_id: string; value: string }>(
      "SELECT cp_id, value FROM configuration WHERE \"key\" = ? AND value != ''",
      [PENDING_IDENTITY_OVERRIDE],
    );
  } catch {
    return; // A database from before the table existed.
  }
  for (const { cp_id: oldId, value: newId } of pending) {
    try {
      const own = database.get<{
        ocpp_identity: string | null;
        ws_url: string;
        central_system_url: string | null;
        supervision_urls: string | null;
      }>(
        "SELECT ocpp_identity, ws_url, central_system_url, supervision_urls " +
          "FROM charge_points WHERE cp_id = ?",
        [oldId],
      );
      if (own?.ocpp_identity) {
        // A station with its own OCPP identity: the identity changes, the
        // cp_id and its rows stay.
        const problem = chargePointIdentityRejection(newId);
        if (problem !== undefined) throw new Error(problem);
        const strip = (url: string) => buildBaseUrl(url, own.ocpp_identity!);
        const urls = own.supervision_urls
          ? (JSON.parse(own.supervision_urls) as string[]).map(strip)
          : null;
        database.run(
          "UPDATE charge_points SET ocpp_identity = ?, ws_url = ?, " +
            "central_system_url = ?, supervision_urls = ? WHERE cp_id = ?",
          [
            newId,
            strip(own.ws_url),
            own.central_system_url ? strip(own.central_system_url) : null,
            urls ? JSON.stringify(urls) : null,
            oldId,
          ],
        );
        database.run(
          "UPDATE configuration SET value = '' WHERE cp_id = ? AND \"key\" = ?",
          [oldId, PENDING_IDENTITY_OVERRIDE],
        );
        console.log(
          `[CPRegistry] Identity of "${oldId}" changed to "${newId}" (applied at start)`,
        );
        continue;
      }
      const reason =
        chargePointIdentityRejection(newId) ??
        (identityTaken(ctx, newId) && newId !== oldId
          ? `${newId} is used by another charge point`
          : undefined);
      if (reason !== undefined) throw new Error(reason);
      if (newId !== oldId) {
        // Rows, stored JSON copies and the network simulation row move in
        // one transaction.
        renameChargePointRows(database, oldId, newId, () => {
          ctx.scenarioRuns.renameChargePoint(oldId, newId);
          ctx.chargingSessions.renameChargePoint(oldId, newId);
          ctx.networkSimManager?.persistCpRenamed(oldId, newId);
        });
        ctx.networkSimManager?.moveCpRenamedInMemory(oldId, newId);
      } else {
        database.run(
          "UPDATE configuration SET value = '' WHERE cp_id = ? AND \"key\" = ?",
          [oldId, PENDING_IDENTITY_OVERRIDE],
        );
      }
      console.log(
        `[CPRegistry] Charge point "${oldId}" renamed to "${newId}" (identity change applied at start)`,
      );
    } catch (error) {
      database.run(
        "UPDATE configuration SET value = '' WHERE cp_id = ? AND \"key\" = ?",
        [oldId, PENDING_IDENTITY_OVERRIDE],
      );
      console.warn(
        `[CPRegistry] Dropped the pending identity "${newId}" of "${oldId}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

/**
 * #924: the charge point `oldId` reboots with a pending identity. The
 * checks are made now (so a refusal reboots it as before) and the rebuild
 * runs on a later turn, once the Reset has settled. Returns false when the
 * rename cannot happen.
 */
export function scheduleIdentityRename(
  ctx: IdentityRenameContext,
  oldId: string,
  newId: string,
): boolean {
  if (
    chargePointIdentityRejection(newId) !== undefined ||
    newId === oldId ||
    identityTaken(ctx, newId) ||
    !ctx.services.has(oldId)
  ) {
    return false;
  }
  setTimeout(() => {
    try {
      renameIdentity(ctx, oldId, newId);
    } catch (error) {
      console.error(
        `[CPRegistry] Rename of "${oldId}" to "${newId}" failed:`,
        error,
      );
    }
  }, 0);
  return true;
}

/**
 * Rename a charge point (#924): the station is rebuilt under `newId` and
 * dials `<wsUrl>/<newId>`, keeping everything that is its own: the
 * configuration the CSMS changed, connector settings, scenarios and their
 * selection, run and session history, logs, network simulation, labels.
 * With a state database every `cp_id` table moves in one transaction;
 * without one the in-memory scenarios and histories are carried over. The
 * old identity disappears (`removed`, then `added` for the new one).
 * Open transactions end like on any reboot; the rebuilt station sends a
 * BootNotification under the new identity.
 *
 * Throws, leaving the old station as it was, when `newId` is invalid, used
 * or the rows cannot be moved.
 */
export function renameIdentity(
  ctx: IdentityRenameContext,
  oldId: string,
  newId: string,
): CLIChargePointService {
  const existing = ctx.services.get(oldId);
  if (!existing) throw new Error(`cpId not found: ${oldId}`);
  const reason = chargePointIdentityRejection(newId);
  if (reason !== undefined) throw new Error(reason);
  if (newId === oldId) return existing;
  if (identityTaken(ctx, newId)) {
    throw new Error(`cpId already exists: ${newId}`);
  }
  const previousInit = existing.getInit();
  // The URL may end in the old identity; the transport appends the new one.
  const baseUrl = (url: string) => buildBaseUrl(url, oldId);
  const nextInit: ChargePointInitOptions = {
    ...previousInit,
    cpId: newId,
    wsUrl: baseUrl(previousInit.wsUrl),
    ...(previousInit.centralSystemUrl !== undefined && {
      centralSystemUrl: baseUrl(previousInit.centralSystemUrl),
    }),
    ...(previousInit.supervisionUrls !== undefined && {
      supervisionUrls: previousInit.supervisionUrls.map(baseUrl),
    }),
  };
  const preparedInit = ctx.prepareInit(nextInit);
  const scenarioSnapshot = existing.snapshotScenarios();
  const engineState = ctx.database ? undefined : existing.engineStateSnapshot();
  // Without a state database nothing else carries what the CSMS changed
  // with ChangeConfiguration across the rebuild (#924).
  const configurationOverrides = ctx.database
    ? undefined
    : storedOverrides(existing.chargePoint.configuration);
  const column = ctx.storedSelection.get(oldId);
  const paramsColumn = ctx.storedParams.get(oldId);

  // Rows first, all in ONE transaction: the table rows, the charge_points
  // URL columns, the `cpId` inside stored run / session JSON and the
  // network simulation row. When anything fails the transaction rolls back
  // and nothing, in the database or in memory, has been touched.
  const previousRow = ctx.database?.get<{
    ws_url: string;
    central_system_url: string | null;
    supervision_urls: string | null;
  }>(
    "SELECT ws_url, central_system_url, supervision_urls " +
      "FROM charge_points WHERE cp_id = ?",
    [oldId],
  );
  const moveRows = (from: string, to: string, urls: StoredUrls): void => {
    const database = ctx.database;
    if (!database) return;
    renameChargePointRows(database, from, to, () => {
      database.run(
        "UPDATE charge_points SET ws_url = ?, central_system_url = ?, " +
          "supervision_urls = ? WHERE cp_id = ?",
        [urls.wsUrl, urls.centralSystemUrl, urls.supervisionUrls, to],
      );
      ctx.scenarioRuns.renameChargePoint(from, to);
      ctx.chargingSessions.renameChargePoint(from, to);
      ctx.networkSimManager?.persistCpRenamed(from, to);
    });
  };
  if (ctx.database) {
    moveRows(oldId, newId, {
      wsUrl: nextInit.wsUrl,
      centralSystemUrl: nextInit.centralSystemUrl ?? nextInit.wsUrl,
      supervisionUrls: nextInit.supervisionUrls
        ? JSON.stringify(nextInit.supervisionUrls)
        : null,
    });
  } else {
    ctx.scenarioRuns.renameChargePoint(oldId, newId);
    ctx.chargingSessions.renameChargePoint(oldId, newId);
  }

  // Take the old station down like update() does, then bring the new up.
  ctx.unsubscribes.get(oldId)?.();
  ctx.unsubscribes.delete(oldId);
  ctx.services.delete(oldId);
  ctx.storedSelection.delete(oldId);
  ctx.storedParams.delete(oldId);
  ctx.notifyRegistryMembership({
    change: "removed",
    cpId: oldId,
    service: existing,
  });
  existing.cleanup();
  if (column !== undefined) ctx.storedSelection.set(newId, column);
  if (paramsColumn !== undefined) ctx.storedParams.set(newId, paramsColumn);
  ctx.networkSimManager?.moveCpRenamedInMemory(oldId, newId);

  let svc: CLIChargePointService;
  try {
    svc = ctx.instantiate(preparedInit, {
      engineState,
      configurationOverrides,
    });
  } catch (error) {
    // Put the old identity back, rows and station.
    ctx.storedSelection.delete(newId);
    ctx.storedParams.delete(newId);
    if (ctx.database && previousRow) {
      moveRows(newId, oldId, {
        wsUrl: previousRow.ws_url,
        centralSystemUrl: previousRow.central_system_url,
        supervisionUrls: previousRow.supervision_urls,
      });
    } else {
      ctx.scenarioRuns.renameChargePoint(newId, oldId);
      ctx.chargingSessions.renameChargePoint(newId, oldId);
    }
    ctx.networkSimManager?.moveCpRenamedInMemory(newId, oldId);
    if (column !== undefined) ctx.storedSelection.set(oldId, column);
    if (paramsColumn !== undefined) ctx.storedParams.set(oldId, paramsColumn);
    const back = ctx.instantiate(previousInit, {
      engineState,
      configurationOverrides,
    });
    back.restoreScenariosFromDatabase();
    for (const { connectorId, definition } of scenarioSnapshot) {
      try {
        back.loadScenario(connectorId, definition);
      } catch {
        // It loaded before; the original error is the one to report.
      }
    }
    ctx.notifyRegistryMembership({
      change: "added",
      cpId: oldId,
      service: back,
    });
    back.connect().catch(() => undefined);
    throw error;
  }
  ctx.networkSimManager?.onCpCreated(newId);
  svc.restoreScenariosFromDatabase();
  for (const { connectorId, definition } of scenarioSnapshot) {
    try {
      svc.loadScenario(connectorId, definition);
    } catch (err) {
      console.warn(
        `[CPRegistry] Failed to re-attach scenario ${definition.id} to ${newId}/connector ${connectorId} during rename:`,
        err,
      );
    }
  }
  if (ctx.scenarioDefinitions instanceof InMemoryScenarioRepository) {
    ctx.scenarioDefinitions.deleteForChargePoint(oldId);
  }
  ctx.notifyInitChange();
  ctx.notifyRegistryMembership({
    change: "added",
    cpId: newId,
    service: svc,
  });
  svc.connect().catch((err) => {
    console.error(
      `[CPRegistry] connect after the rename to "${newId}" failed:`,
      err,
    );
  });
  return svc;
}

/**
 * Let the registry rename `svc` through ChangeConfiguration
 * `ChargePointIdentity` / SetVariables `SecurityCtrlr.Identity`. Not for the
 * SOAP versions, whose callback URL carries the identity: their key stays
 * Rejected.
 */
function enableIdentityRename(
  svc: CLIChargePointService,
  host: IdentityRenameHost,
): void {
  if (svc.isSoapChargePoint()) return;
  svc.chargePoint.identityRename.enable(host);
}

/** Put the configuration the CSMS changed back after a rebuild without a
 *  database. */
function restoreConfigurationOverrides(
  svc: CLIChargePointService,
  rows: { key: string; value: string }[],
): void {
  restoreStoredOverrides(svc.chargePoint.configuration, rows);
}

/** What `instantiate` does for a new service: let it be renamed by the CSMS
 *  and give back the configuration of the station it replaces. */
export function wireIdentityRename(
  ctx: () => IdentityRenameContext,
  svc: CLIChargePointService,
  cpId: string,
  configurationOverrides?: { key: string; value: string }[],
): void {
  // A station with its own OCPP identity renames that identity only: the
  // cpId, the process-wide key, stays, so nothing needs to be unique here.
  const separate = svc.getInit().ocppIdentity !== undefined;
  enableIdentityRename(
    svc,
    separate
      ? {
          isTaken: () => false,
          applyAtReboot: (newId) =>
            scheduleOcppIdentityRename(ctx(), cpId, newId),
        }
      : {
          isTaken: (id) => identityTaken(ctx(), id),
          applyAtReboot: (newId) => scheduleIdentityRename(ctx(), cpId, newId),
        },
  );
  if (configurationOverrides) {
    restoreConfigurationOverrides(svc, configurationOverrides);
  }
}

/**
 * A station with its own `ocppIdentity` is renamed on the wire only: the
 * identity of the next connection, the Basic username and the URLs derived
 * from it change, the `cpId` and every row keyed by it stay. Checks run now
 * (a refusal reboots the station as before), the rebuild on a later turn.
 */
export function scheduleOcppIdentityRename(
  ctx: IdentityRenameContext,
  cpId: string,
  newIdentity: string,
): boolean {
  const svc = ctx.services.get(cpId);
  const current = svc?.getInit().ocppIdentity;
  if (
    !svc ||
    current === undefined ||
    chargePointIdentityRejection(newIdentity) !== undefined ||
    newIdentity === current
  ) {
    return false;
  }
  setTimeout(() => {
    try {
      renameOcppIdentity(ctx, cpId, newIdentity);
    } catch (error) {
      console.error(
        `[CPRegistry] Identity change of "${cpId}" to "${newIdentity}" failed:`,
        error,
      );
    }
  }, 0);
  return true;
}

/** The URLs of `init` without the identity the transport appends. */
function withoutIdentity(
  init: ChargePointInitOptions,
  identity: string,
): Pick<
  ChargePointInitOptions,
  "wsUrl" | "centralSystemUrl" | "supervisionUrls"
> {
  const strip = (url: string) => buildBaseUrl(url, identity);
  return {
    wsUrl: strip(init.wsUrl),
    ...(init.centralSystemUrl !== undefined && {
      centralSystemUrl: strip(init.centralSystemUrl),
    }),
    ...(init.supervisionUrls !== undefined && {
      supervisionUrls: init.supervisionUrls.map(strip),
    }),
  };
}

/** Rebuild the station `cpId` with another `ocppIdentity` (see {@link scheduleOcppIdentityRename}). */
export function renameOcppIdentity(
  ctx: IdentityRenameContext,
  cpId: string,
  newIdentity: string,
): CLIChargePointService {
  const existing = ctx.services.get(cpId);
  if (!existing) throw new Error(`cpId not found: ${cpId}`);
  const reason = chargePointIdentityRejection(newIdentity);
  if (reason !== undefined) throw new Error(reason);
  const previousInit = existing.getInit();
  const current = previousInit.ocppIdentity;
  if (current === undefined) throw new Error(`${cpId} has no ocppIdentity`);
  if (newIdentity === current) return existing;
  const urls = withoutIdentity(previousInit, current);
  const nextInit: ChargePointInitOptions = {
    ...previousInit,
    ...urls,
    ocppIdentity: newIdentity,
  };
  const preparedInit = ctx.prepareInit(nextInit);
  const scenarioSnapshot = existing.snapshotScenarios();
  const engineState = ctx.database ? undefined : existing.engineStateSnapshot();
  const configurationOverrides = ctx.database
    ? undefined
    : storedOverrides(existing.chargePoint.configuration);
  if (ctx.database) {
    ctx.database.run(
      "UPDATE charge_points SET ocpp_identity = ?, ws_url = ?, " +
        "central_system_url = ?, supervision_urls = ? WHERE cp_id = ?",
      [
        newIdentity,
        urls.wsUrl,
        urls.centralSystemUrl ?? urls.wsUrl,
        urls.supervisionUrls ? JSON.stringify(urls.supervisionUrls) : null,
        cpId,
      ],
    );
    ctx.database.run(
      "UPDATE configuration SET value = '' WHERE cp_id = ? AND \"key\" = ?",
      [cpId, PENDING_IDENTITY_OVERRIDE],
    );
  }
  ctx.unsubscribes.get(cpId)?.();
  ctx.unsubscribes.delete(cpId);
  ctx.services.delete(cpId);
  ctx.notifyRegistryMembership({ change: "removed", cpId, service: existing });
  existing.cleanup();
  const svc = ctx.instantiate(preparedInit, {
    engineState,
    configurationOverrides,
  });
  svc.restoreScenariosFromDatabase();
  for (const { connectorId, definition } of scenarioSnapshot) {
    try {
      svc.loadScenario(connectorId, definition);
    } catch (err) {
      console.warn(
        `[CPRegistry] Failed to re-attach scenario ${definition.id} to ${cpId}/connector ${connectorId} during an identity change:`,
        err,
      );
    }
  }
  ctx.notifyInitChange();
  ctx.notifyRegistryMembership({ change: "added", cpId, service: svc });
  svc.connect().catch((err) => {
    console.error(`[CPRegistry] ${cpId} failed to reconnect:`, err);
  });
  return svc;
}
