// #569: moving a daemon-hosted OCPP 1.6J charge point to another central
// system through ChangeConfiguration `SimCsmsUrl`, applied at a Reset or a
// daemon restart, with a bounded fall-back to the last known good URL.

import type { CLIChargePointService } from "../../service";
import type { ChargePointInitOptions } from "../../types";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import { storedOverrides } from "@ocpp-cp-simulator/core/cp/domain/charge-point/configurationChangeInterceptors";
import {
  CSMS_URL_CHANGE_KEY,
  csmsUrlChangeTimings,
  csmsUrlRejection,
  endpointUrlOf,
  PENDING_CSMS_URL_OVERRIDE,
  sameEndpoint,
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

/** The init of `init`'s station on another endpoint URL. */
function withEndpoint(
  init: ChargePointInitOptions,
  url: string,
): ChargePointInitOptions {
  return {
    ...init,
    wsUrl: url,
    ...(init.centralSystemUrl !== undefined && { centralSystemUrl: url }),
  };
}

/**
 * Rebuild `cpId` on `url` and connect it. With `fallbackUrl` the new station
 * is on probation: when the central system at `url` has not answered a
 * BootNotification with Accepted or Pending within
 * `csmsUrlChangeTimings.probationMs`, it is rebuilt on `fallbackUrl`.
 */
export function switchCsmsUrl(
  ctx: CsmsUrlChangeContext,
  cpId: string,
  url: string,
  fallbackUrl?: string,
): CLIChargePointService {
  const existing = ctx.services.get(cpId);
  if (!existing) throw new Error(`cpId not found: ${cpId}`);
  const overrides = ctx.database
    ? undefined
    : storedOverrides(existing.chargePoint.configuration);
  const svc = ctx.rebuild(withEndpoint(existing.getInit(), url), overrides);
  console.log(
    `[CPRegistry] Charge point "${cpId}" switched to the central system ${url}`,
  );
  if (fallbackUrl !== undefined) armProbation(ctx, cpId, svc, fallbackUrl);
  svc.connect().catch((err) => {
    console.error(`[CPRegistry] connect of "${cpId}" to ${url} failed:`, err);
  });
  return svc;
}

/** See {@link switchCsmsUrl}. */
export function armProbation(
  ctx: CsmsUrlChangeContext,
  cpId: string,
  svc: CLIChargePointService,
  fallbackUrl: string,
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
      `[CPRegistry] Charge point "${cpId}": the central system at ${endpointUrlOf(svc.getInit().wsUrl, cpId)} did not accept a BootNotification within ${csmsUrlChangeTimings.probationMs / 1000}s; back to ${fallbackUrl}`,
    );
    try {
      switchCsmsUrl(ctx, cpId, fallbackUrl);
    } catch (error) {
      console.error(
        `[CPRegistry] Fall-back of "${cpId}" to ${fallbackUrl} failed:`,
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
  if (!canSwitch(svc)) return;
  const activeUrl = () => endpointUrlOf(svc.getInit().wsUrl, cpId);
  svc.chargePoint.csmsUrlChange.enable({
    activeUrl,
    applyAtReboot: (url) => {
      const context = ctx();
      if (context.services.get(cpId) !== svc) return false;
      const previous = activeUrl();
      if (csmsUrlRejection(url, previous) !== undefined) return false;
      // On a later turn, once the Reset has settled.
      setTimeout(() => {
        // Rebuilt or removed meanwhile (cp.update, cp.delete, shutdown).
        if (ctx().services.get(cpId) !== svc) return;
        try {
          switchCsmsUrl(ctx(), cpId, url, previous);
        } catch (error) {
          console.error(
            `[CPRegistry] Switch of "${cpId}" to ${url} failed:`,
            error,
          );
        }
      }, 0);
      return true;
    },
  });
}

/**
 * A daemon restart is a reboot of every charge point: a pending `SimCsmsUrl`
 * of an opted-in 1.6J row is written to its `ws_url` before the rows are
 * read, and cleared. Returns the switched charge points with the URL each
 * falls back to (the caller arms the probation once they are restored).
 */
export function applyPendingCsmsUrlsFromDatabase(
  database: Database | null,
): Map<string, string> {
  const switched = new Map<string, string>();
  if (!database) return switched;
  let rows: { cp_id: string; value: string }[];
  try {
    rows = database.all<{ cp_id: string; value: string }>(
      "SELECT cp_id, value FROM configuration WHERE \"key\" = ? AND value != ''",
      [PENDING_CSMS_URL_OVERRIDE],
    );
  } catch {
    return switched; // A database from before the table existed.
  }
  for (const { cp_id: cpId, value: url } of rows) {
    const clear = () =>
      database.run(
        "UPDATE configuration SET value = '' WHERE cp_id = ? AND \"key\" = ?",
        [cpId, PENDING_CSMS_URL_OVERRIDE],
      );
    try {
      const row = database.get<{
        ws_url: string;
        ocpp_version: string | null;
        supervision_urls: string | null;
      }>(
        "SELECT ws_url, ocpp_version, supervision_urls FROM charge_points WHERE cp_id = ?",
        [cpId],
      );
      const optIn = database.get<{ value: string }>(
        'SELECT value FROM configuration WHERE cp_id = ? AND "key" = ?',
        [cpId, CSMS_URL_CHANGE_KEY],
      );
      const previous = row ? endpointUrlOf(row.ws_url, cpId) : "";
      const reason = !row
        ? "the charge point is not stored"
        : (row.ocpp_version ?? "OCPP-1.6J") !== "OCPP-1.6J" ||
            row.supervision_urls !== null
          ? "the charge point cannot switch its URL"
          : optIn?.value !== "true"
            ? `${CSMS_URL_CHANGE_KEY} is off`
            : csmsUrlRejection(url, previous);
      if (reason !== undefined) throw new Error(reason);
      if (!sameEndpoint(url, previous)) {
        database.run(
          "UPDATE charge_points SET ws_url = ?, central_system_url = ? WHERE cp_id = ?",
          [url, url, cpId],
        );
        switched.set(cpId, previous);
        console.log(
          `[CPRegistry] Charge point "${cpId}" switched to the central system ${url} (applied at start)`,
        );
      }
      clear();
    } catch (error) {
      clear();
      console.warn(
        `[CPRegistry] Dropped the pending SimCsmsUrl "${url}" of "${cpId}": ${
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
    for (const [cpId, fallbackUrl] of switched) {
      const svc = this.services.get(cpId);
      if (svc) armProbation(this.context(), cpId, svc, fallbackUrl);
    }
    return restored;
  }
}
