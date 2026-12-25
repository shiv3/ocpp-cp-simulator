// #569: moving a daemon-hosted OCPP 1.6J charge point to another central
// system (ChangeConfiguration `SimCsmsUrl`) and/or OCPP version
// (`SimOcppVersion`), applied at a Reset or a daemon restart, with a bounded
// fall-back to the last known good URL and version.

import type { CLIChargePointService } from "../../service";
import type { ChargePointInitOptions } from "../../types";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import { storedOverrides } from "@ocpp-cp-simulator/core/cp/domain/charge-point/configurationChangeInterceptors";
import {
  CSMS_URL_CHANGE_KEY,
  csmsUrlChangeTimings,
  csmsUrlRejection,
  endpointUrlOf,
  ocppVersionRejection,
  PENDING_CSMS_URL_OVERRIDE,
  PENDING_OCPP_VERSION_OVERRIDE,
  sameEndpoint,
  type CsmsConnection,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/csmsEndpoint";

/** What the CSMS URL change needs from the registry that owns it. */
export interface CsmsUrlChangeContext {
  readonly database: Database | null;
  readonly services: ReadonlyMap<string, CLIChargePointService>;
  /** `CPRegistry.update` with the configuration of the replaced station
   *  carried over when there is no state database. */
  rebuild(
    init: ChargePointInitOptions,
    configurationOverrides?: { key: string; value: string }[],
  ): CLIChargePointService;
}

/** Only an OCPP 1.6J WebSocket station with a single URL can switch. */
function canSwitch(svc: CLIChargePointService): boolean {
  const init = svc.getInit();
  return (
    !svc.isSoapChargePoint() &&
    (init.ocppVersion ?? "OCPP-1.6J") === "OCPP-1.6J" &&
    (init.supervisionUrls === undefined || init.supervisionUrls.length === 0)
  );
}

/** The init of `init`'s station on another endpoint URL and version. */
function withConnection(
  init: ChargePointInitOptions,
  target: CsmsConnection,
): ChargePointInitOptions {
  return {
    ...init,
    wsUrl: target.url,
    ocppVersion: target.ocppVersion,
    ...(init.centralSystemUrl !== undefined && {
      centralSystemUrl: target.url,
    }),
  };
}

/** Where `svc` connects now. */
function connectionOf(svc: CLIChargePointService): CsmsConnection {
  const init = svc.getInit();
  return {
    url: endpointUrlOf(init.wsUrl, init.cpId),
    ocppVersion: init.ocppVersion ?? "OCPP-1.6J",
  };
}

const describe = (c: CsmsConnection) => `${c.url} (${c.ocppVersion})`;

/**
 * Rebuild `cpId` on `target` and connect it. With `fallback` the new station
 * is on probation: when the central system at `target` has not answered a
 * BootNotification with Accepted or Pending within
 * `csmsUrlChangeTimings.probationMs`, it is rebuilt on `fallback`.
 */
export function switchCsmsUrl(
  ctx: CsmsUrlChangeContext,
  cpId: string,
  target: CsmsConnection,
  fallback?: CsmsConnection,
): CLIChargePointService {
  const existing = ctx.services.get(cpId);
  if (!existing) throw new Error(`cpId not found: ${cpId}`);
  const overrides = ctx.database
    ? undefined
    : storedOverrides(existing.chargePoint.configuration);
  const svc = ctx.rebuild(
    withConnection(existing.getInit(), target),
    overrides,
  );
  console.log(
    `[CPRegistry] Charge point "${cpId}" switched to the central system ${describe(target)}`,
  );
  if (fallback !== undefined) armProbation(ctx, cpId, svc, fallback);
  svc.connect().catch((err) => {
    console.error(
      `[CPRegistry] connect of "${cpId}" to ${describe(target)} failed:`,
      err,
    );
  });
  return svc;
}

/** See {@link switchCsmsUrl}. */
export function armProbation(
  ctx: CsmsUrlChangeContext,
  cpId: string,
  svc: CLIChargePointService,
  fallback: CsmsConnection,
): void {
  let answered = false;
  const off = svc.chargePoint.events.on("bootNotificationResult", (result) => {
    if (result.status === "Accepted" || result.status === "Pending") {
      answered = true;
      off();
    }
  });
  const timer = setTimeout(() => {
    off();
    // Rebuilt or removed since: that station is not on probation.
    if (answered || ctx.services.get(cpId) !== svc) return;
    console.warn(
      `[CPRegistry] Charge point "${cpId}": the central system at ${describe(connectionOf(svc))} did not accept a BootNotification within ${csmsUrlChangeTimings.probationMs / 1000}s; back to ${describe(fallback)}`,
    );
    try {
      switchCsmsUrl(ctx, cpId, fallback);
    } catch (error) {
      console.error(
        `[CPRegistry] Fall-back of "${cpId}" to ${describe(fallback)} failed:`,
        error,
      );
    }
  }, csmsUrlChangeTimings.probationMs);
  // A pending fall-back does not keep the process alive.
  (timer as { unref?: () => void }).unref?.();
}

/** What `instantiate` does for a new service: let the CSMS move it. */
export function wireCsmsUrlChange(
  ctx: () => CsmsUrlChangeContext,
  svc: CLIChargePointService,
  cpId: string,
): void {
  // Opt-in per station: without the capability it has none of the keys.
  if (!svc.getInit().chargerCapabilities?.csmsUrlChange || !canSwitch(svc)) {
    return;
  }
  svc.chargePoint.csmsUrlChange.enable({
    activeUrl: () => connectionOf(svc).url,
    activeVersion: () => connectionOf(svc).ocppVersion,
    applyAtReboot: (target) => {
      const context = ctx();
      if (context.services.get(cpId) !== svc) return false;
      const previous = connectionOf(svc);
      if (
        csmsUrlRejection(target.url, previous.url) !== undefined ||
        ocppVersionRejection(target.ocppVersion) !== undefined
      ) {
        return false;
      }
      // On a later turn, once the Reset has settled.
      setTimeout(() => {
        // Rebuilt or removed meanwhile (cp.update, cp.delete, shutdown).
        if (ctx().services.get(cpId) !== svc) return;
        try {
          switchCsmsUrl(ctx(), cpId, target, previous);
        } catch (error) {
          console.error(
            `[CPRegistry] Switch of "${cpId}" to ${describe(target)} failed:`,
            error,
          );
        }
      }, 0);
      return true;
    },
  });
}

/** The stored chargerCapabilities names `csmsUrlChange`; anything unreadable
 *  counts as absent, so a damaged row never widens what is allowed. */
function hasCsmsUrlChangeCapability(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const value = JSON.parse(raw) as { csmsUrlChange?: unknown } | null;
    const flag = value?.csmsUrlChange;
    return typeof flag === "object" && flag !== null && !Array.isArray(flag);
  } catch {
    return false;
  }
}

/**
 * A daemon restart is a reboot of every charge point: a pending `SimCsmsUrl`
 * and/or `SimOcppVersion` of an opted-in 1.6J row is written to its
 * `ws_url` / `ocpp_version` before the rows are read, and cleared. Returns
 * the switched charge points with the connection each falls back to (the
 * caller arms the probation once they are restored).
 */
export function applyPendingCsmsUrlsFromDatabase(
  database: Database | null,
): Map<string, CsmsConnection> {
  const switched = new Map<string, CsmsConnection>();
  if (!database) return switched;
  let rows: { cp_id: string; key: string; value: string }[];
  try {
    rows = database.all<{ cp_id: string; key: string; value: string }>(
      'SELECT cp_id, "key", value FROM configuration WHERE "key" IN (?, ?) AND value != \'\'',
      [PENDING_CSMS_URL_OVERRIDE, PENDING_OCPP_VERSION_OVERRIDE],
    );
  } catch {
    return switched; // A database from before the table existed.
  }
  const pending = new Map<string, { url?: string; ocppVersion?: string }>();
  for (const row of rows) {
    const entry = pending.get(row.cp_id) ?? {};
    if (row.key === PENDING_CSMS_URL_OVERRIDE) entry.url = row.value;
    else entry.ocppVersion = row.value;
    pending.set(row.cp_id, entry);
  }
  for (const [cpId, entry] of pending) {
    const clear = () =>
      database.run(
        "UPDATE configuration SET value = '' WHERE cp_id = ? AND \"key\" IN (?, ?)",
        [cpId, PENDING_CSMS_URL_OVERRIDE, PENDING_OCPP_VERSION_OVERRIDE],
      );
    const wanted = `${entry.url ?? "(URL kept)"} (${entry.ocppVersion ?? "version kept"})`;
    try {
      const row = database.get<{
        ws_url: string;
        ocpp_version: string | null;
        supervision_urls: string | null;
        charger_capabilities: string | null;
      }>(
        "SELECT ws_url, ocpp_version, supervision_urls, charger_capabilities FROM charge_points WHERE cp_id = ?",
        [cpId],
      );
      const optIn = database.get<{ value: string }>(
        'SELECT value FROM configuration WHERE cp_id = ? AND "key" = ?',
        [cpId, CSMS_URL_CHANGE_KEY],
      );
      const previous: CsmsConnection | null = row
        ? {
            url: endpointUrlOf(row.ws_url, cpId),
            ocppVersion: row.ocpp_version ?? "OCPP-1.6J",
          }
        : null;
      const target: CsmsConnection | null = previous
        ? {
            url: entry.url ?? previous.url,
            ocppVersion: entry.ocppVersion ?? previous.ocppVersion,
          }
        : null;
      const reason =
        !row || !previous || !target
          ? "the charge point is not stored"
          : previous.ocppVersion !== "OCPP-1.6J" ||
              row.supervision_urls !== null
            ? "the charge point cannot switch its URL"
            : !hasCsmsUrlChangeCapability(row.charger_capabilities)
              ? "chargerCapabilities.csmsUrlChange is not set (or cannot be read)"
              : optIn?.value !== "true"
                ? `${CSMS_URL_CHANGE_KEY} is off`
                : (csmsUrlRejection(target.url, previous.url) ??
                  ocppVersionRejection(target.ocppVersion));
      if (reason !== undefined) throw new Error(reason);
      if (
        target &&
        previous &&
        (!sameEndpoint(target.url, previous.url) ||
          target.ocppVersion !== previous.ocppVersion)
      ) {
        database.run(
          "UPDATE charge_points SET ws_url = ?, central_system_url = ?, ocpp_version = ? WHERE cp_id = ?",
          [target.url, target.url, target.ocppVersion, cpId],
        );
        switched.set(cpId, previous);
        console.log(
          `[CPRegistry] Charge point "${cpId}" switched to the central system ${describe(target)} (applied at start)`,
        );
      }
      clear();
    } catch (error) {
      clear();
      console.warn(
        `[CPRegistry] Dropped the pending ${wanted} of "${cpId}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  return switched;
}

/** What `CPRegistry.update` takes besides the new init. */
export interface UpdateOptions {
  /** #569: the configuration of the replaced station, carried over when
   *  there is no state database. */
  readonly configurationOverrides?: { key: string; value: string }[];
}

/** The registry's side of the CSMS URL change: wiring, restart, switch. */
export class CsmsUrlChanges {
  constructor(
    private readonly database: Database | null,
    private readonly services: ReadonlyMap<string, CLIChargePointService>,
    private readonly update: (
      init: ChargePointInitOptions,
      options: UpdateOptions,
    ) => CLIChargePointService,
  ) {}

  private context(): CsmsUrlChangeContext {
    return {
      database: this.database,
      services: this.services,
      rebuild: (init, configurationOverrides) =>
        this.update(init, { configurationOverrides }),
    };
  }

  /** Let the CSMS move `svc`; before the identity wiring, which puts
   *  carried-over overrides back once every key exists. */
  wire(svc: CLIChargePointService, cpId: string): void {
    wireCsmsUrlChange(() => this.context(), svc, cpId);
  }

  /** A restart is a reboot: pending URLs apply before `restore` reads the
   *  rows, and each switched station is on probation once restored. */
  restore<T>(restore: () => T): T {
    const switched = applyPendingCsmsUrlsFromDatabase(this.database);
    const restored = restore();
    for (const [cpId, fallback] of switched) {
      const svc = this.services.get(cpId);
      if (svc) armProbation(this.context(), cpId, svc, fallback);
    }
    return restored;
  }
}
