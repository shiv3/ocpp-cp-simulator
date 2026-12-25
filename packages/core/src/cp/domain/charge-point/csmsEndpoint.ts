/**
 * #569: moving an OCPP 1.6J charge point to another central system through
 * the vendor key `SimCsmsUrl`. OCPP-J 1.6 §3.1.1 leaves how a charge point
 * obtains its OCPP-J endpoint URL outside the specification; this simulator
 * takes it from `SimCsmsUrl` when the operator opted in with
 * `SimCsmsUrlChange`. The value is the endpoint URL; the identity is appended
 * to it, as for the URL the charge point was created with.
 */

/** Operator-only opt-in (read-only for the CSMS). */
export const CSMS_URL_CHANGE_KEY = "SimCsmsUrlChange";
/** The active OCPP-J endpoint URL; a write is a pending change. */
export const CSMS_URL_KEY = "SimCsmsUrl";
/** The pending endpoint URL, "" when none (read-only). */
export const CSMS_URL_PENDING_KEY = "SimCsmsUrlPending";
/** The active OCPP version; a write is a pending change (same opt-in). */
export const OCPP_VERSION_KEY = "SimOcppVersion";
/** The pending OCPP version, "" when none (read-only). */
export const OCPP_VERSION_PENDING_KEY = "SimOcppVersionPending";

/**
 * The versions `SimOcppVersion` accepts: the OCPP-J (WebSocket) versions of
 * the simulator. The SOAP versions need a callback URL the CSMS cannot give
 * over this key.
 */
export const MIGRATION_OCPP_VERSIONS: readonly string[] = [
  "OCPP-1.6J",
  "OCPP-2.0.1",
  "OCPP-2.1",
];

/** Why `value` cannot be the station's OCPP version, or `undefined`. */
export function ocppVersionRejection(value: string): string | undefined {
  return MIGRATION_OCPP_VERSIONS.includes(value)
    ? undefined
    : `${value} is not one of ${MIGRATION_OCPP_VERSIONS.join(", ")}`;
}

/**
 * Where a pending (accepted, not yet applied) endpoint URL is stored in the
 * per-charge-point `configuration` table. Not a configuration key, so the
 * store never loads it as a value; it moves with a `cp_id` rename. An empty
 * string means "nothing pending".
 */
export const PENDING_CSMS_URL_OVERRIDE = "$pendingCsmsUrl";
/** The same for a pending `SimOcppVersion`. */
export const PENDING_OCPP_VERSION_OVERRIDE = "$pendingOcppVersion";

/** Where a station connects: endpoint URL and OCPP version. */
export interface CsmsConnection {
  readonly url: string;
  readonly ocppVersion: string;
}

/** The value of ChangeConfiguration.req is a CiString500 (OCPP 1.6 §6.9). */
export const CSMS_URL_MAX_LENGTH = 500;

/**
 * The endpoint URL behind a charge point's configured URL: the configured
 * URL without a trailing `/<identity>` (the transport appends the identity).
 */
export function endpointUrlOf(wsUrl: string, identity: string): string {
  if (wsUrl.endsWith(`/${identity}`)) {
    return wsUrl.slice(0, -identity.length - 1);
  }
  if (wsUrl.endsWith(`/${identity}/`)) {
    return wsUrl.slice(0, -identity.length - 2);
  }
  return wsUrl;
}

/** Whether two endpoint URLs name the same endpoint (a trailing `/` aside). */
export function sameEndpoint(a: string, b: string): boolean {
  const strip = (u: string) => (u.endsWith("/") ? u.slice(0, -1) : u);
  return strip(a) === strip(b);
}

/**
 * Why `value` cannot become the endpoint URL of a station whose active
 * endpoint is `active`, or `undefined` when it can: an absolute ws:// or
 * wss:// URL (OCPP-J 1.6 §3.1.1) of at most {@link CSMS_URL_MAX_LENGTH}
 * characters, without query, fragment or user info (credentials stay in the
 * security keys), and not a ws:// URL while the active one is wss:// (a
 * change never turns TLS off silently).
 */
export function csmsUrlRejection(
  value: string,
  active: string,
): string | undefined {
  if (value.length > CSMS_URL_MAX_LENGTH) {
    return `the URL is longer than ${CSMS_URL_MAX_LENGTH} characters`;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "the value is not an absolute URL";
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    return `the scheme ${url.protocol} is not ws: or wss:`;
  }
  if (url.search !== "" || value.includes("?")) {
    return "the URL has a query";
  }
  if (url.hash !== "" || value.includes("#")) {
    return "the URL has a fragment";
  }
  if (url.username !== "" || url.password !== "") {
    return "the URL carries user info";
  }
  if (url.protocol === "ws:" && active.toLowerCase().startsWith("wss:")) {
    return "the active URL uses wss://; a ws:// URL would turn TLS off";
  }
  return undefined;
}

/**
 * How a change behaves. `pollMs` / `drainTimeoutMs`: the wait for the
 * transaction messages of the Reset to settle before the switch (as for the
 * #924 identity change). `probationMs`: how long the new central system has
 * to answer a BootNotification with Accepted or Pending before the station
 * goes back to its last known good URL. Mutable only so tests can shorten
 * them.
 */
export const csmsUrlChangeTimings = {
  pollMs: 100,
  drainTimeoutMs: 30_000,
  probationMs: 180_000,
};

/** What the host that owns a charge point's connection provides. */
export interface CsmsUrlChangeHost {
  /** The endpoint URL the station is connected to now. */
  activeUrl(): string;
  /** The OCPP version the station runs now. */
  activeVersion(): string;
  /**
   * The charge point reboots (Reset): switch to `target` now. Returns true
   * when the host took the charge point over (it is rebuilt with the new URL
   * and version and this instance must do nothing more).
   */
  applyAtReboot(target: CsmsConnection): boolean;
}
