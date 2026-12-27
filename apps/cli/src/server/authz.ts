// The control plane's authorization seam (#979).
//
// One check per entry point: RPC dispatch (Socket.IO `rpc` and the MCP tools,
// which all go through `runRpc`), `events.subscribe` (the `"*"` room
// included) and the HTTP routes. Every check is fail-closed: no principal,
// or a method, scope or route without an entry, is refused.
//
// Authentication is unchanged. Each mode the daemon has today maps to one
// principal holding every permission, so nothing a client can do changes:
//   - no Basic Auth configured (loopback, or `--unsafe-remote`): `local`
//   - `--web-console-basic-auth-*`: `basic:<username>`, one per user
// A later step (bearer tokens, role mapping) only has to build narrower
// principals; the checks below already hold.

import {
  ANY_PRINCIPAL,
  CONTROL_PERMISSIONS,
  EVENT_SCOPE_PERMISSIONS,
  FIXED_EVENT_SCOPES,
  HTTP_ROUTE_ACCESS,
  METHOD_PERMISSIONS,
  PARAM_PERMISSIONS,
  ROLE_PRESETS,
  eventScopeKind,
  type AccessRequirement,
  type ControlPermission,
  type HttpRoute,
  type RolePreset,
} from "@ocpp-cp-simulator/contracts/controlPlaneAccess";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import type { BasicAuthUser, WebConsoleBasicAuth } from "./basicAuthUsers";

export interface Principal {
  /** Stable identifier for logs and a later audit trail; never a secret. */
  readonly id: string;
  /** How the principal was established. */
  readonly kind: "local" | "basic-auth" | "test";
  readonly permissions: ReadonlySet<ControlPermission>;
}

const ALL_PERMISSIONS: ReadonlySet<ControlPermission> = new Set(
  CONTROL_PERMISSIONS,
);

/** The principal of a daemon without Basic Auth: everything, as today. */
export const LOCAL_PRINCIPAL: Principal = Object.freeze({
  id: "local",
  kind: "local",
  permissions: ALL_PERMISSIONS,
});

/** The principal behind the shared Basic Auth credential: everything, or
 *  the preset `--web-console-basic-auth-role` names. */
export function basicAuthPrincipal(
  username: string,
  role?: RolePreset,
): Principal {
  return {
    id: `basic:${username}`,
    kind: "basic-auth",
    permissions: role ? new Set(ROLE_PRESETS[role]) : ALL_PERMISSIONS,
  };
}

/** The principal today's authentication configuration yields. */
export function principalForAuthMode(
  basicAuth:
    | { readonly username: string; readonly role?: RolePreset }
    | null
    | undefined,
): Principal {
  return basicAuth
    ? basicAuthPrincipal(basicAuth.username, basicAuth.role)
    : LOCAL_PRINCIPAL;
}

/** The principal `user` of the gate acts as: the daemon's own for the user of
 *  the flags, one with its role for each of the others. */
export function principalOfUser(
  user: BasicAuthUser,
  basicAuth: WebConsoleBasicAuth,
  daemonPrincipal: Principal,
): Principal {
  return user === basicAuth
    ? daemonPrincipal
    : basicAuthPrincipal(user.username, user.role);
}

/** The principal of a daemon's callers: the configured one, else the one its
 *  authentication mode yields. */
export function resolvePrincipal(deps: {
  readonly principal?: Principal;
  readonly webConsoleBasicAuth?: { readonly username: string } | null;
}): Principal {
  return deps.principal ?? principalForAuthMode(deps.webConsoleBasicAuth);
}

/**
 * The principal of a Socket.IO socket. A socket only reaches `connection`
 * once the handshake middleware (`registerSocketAuth`) accepted it, so it acts
 * as the daemon's principal, unless a middleware that establishes a
 * per-socket identity put one in `socket.data.principal`.
 */
export function socketPrincipal(
  socket: unknown,
  daemonPrincipal: Principal,
): Principal {
  const data = (socket as { data?: { principal?: Principal } }).data;
  return data?.principal ?? daemonPrincipal;
}

/** A principal with exactly these permissions (tests, later role mapping). */
export function principalWith(
  id: string,
  permissions: Iterable<ControlPermission>,
): Principal {
  return { id, kind: "test", permissions: new Set(permissions) };
}

function satisfies(
  principal: Principal | null | undefined,
  requirement: AccessRequirement | undefined,
): boolean {
  if (!principal || requirement === undefined) return false;
  if (requirement === ANY_PRINCIPAL) return true;
  return principal.permissions.has(requirement);
}

/**
 * Whether the principal may call the method. Unknown methods are refused. A
 * method with a param rule (`PARAM_PERMISSIONS`) is judged on the raw params
 * too; called without them it is judged as if the rule applied, so a caller
 * that forgets them is refused rather than let through.
 */
export function canCallMethod(
  principal: Principal | null | undefined,
  method: string,
  params?: unknown,
): boolean {
  const requirement = Object.hasOwn(METHOD_PERMISSIONS, method)
    ? METHOD_PERMISSIONS[method as keyof typeof METHOD_PERMISSIONS]
    : undefined;
  if (!satisfies(principal, requirement)) return false;
  const rule = Object.hasOwn(PARAM_PERMISSIONS, method)
    ? PARAM_PERMISSIONS[method as keyof typeof PARAM_PERMISSIONS]
    : undefined;
  if (!rule) return true;
  const record =
    params !== null && typeof params === "object" && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : null;
  if (record !== null && !rule.applies(record)) return true;
  return satisfies(principal, rule.needs);
}

/** Whether the principal may join the `events.subscribe` scope. */
export function canSubscribe(
  principal: Principal | null | undefined,
  scope: string,
): boolean {
  return satisfies(principal, EVENT_SCOPE_PERMISSIONS[eventScopeKind(scope)]);
}

/** Whether the principal may use the HTTP route past the network gate. */
export function canUseHttpRoute(
  principal: Principal | null | undefined,
  route: HttpRoute,
): boolean {
  const access: string = HTTP_ROUTE_ACCESS[route];
  if (access === "public" || access === "ocpp" || access === "per-call") {
    return true;
  }
  return satisfies(principal, access as ControlPermission);
}

/** {@link canCallMethod}, throwing the wire's `unauthorized` failure. */
export function authorizeMethod(
  principal: Principal | null | undefined,
  method: string,
  params?: unknown,
): void {
  if (!canCallMethod(principal, method, params)) {
    throw new RpcFailure("unauthorized", "");
  }
}

/** The fixed `events.subscribe` scopes, from the contract's list, so the
 *  table and the daemon cannot disagree on which scopes exist. */
export function isFixedEventScope(scope: string): boolean {
  return (FIXED_EVENT_SCOPES as readonly string[]).includes(scope);
}

/**
 * `events.subscribe` (named event and `rpc` form): the method, then the scope.
 * Run before the daemon checks that the scope exists, so a refused caller
 * cannot probe which cpIds do.
 */
export function authorizeSubscription(
  principal: Principal | null | undefined,
  scope: string,
): void {
  if (
    !canCallMethod(principal, "events.subscribe") ||
    !canSubscribe(principal, scope)
  ) {
    throw new RpcFailure("unauthorized", "");
  }
}
