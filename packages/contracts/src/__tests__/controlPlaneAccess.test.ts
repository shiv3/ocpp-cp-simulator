import { describe, expect, it } from "vitest";

import { METHODS } from "../methods";
import {
  ANY_PRINCIPAL,
  CONTROL_PERMISSIONS,
  EVENT_SCOPE_PERMISSIONS,
  FIXED_EVENT_SCOPES,
  HTTP_ROUTE_ACCESS,
  METHOD_PERMISSIONS,
  ROLE_PRESETS,
  eventScopeKind,
} from "../controlPlaneAccess";

// #979: the authorization check refuses anything without an entry, so a
// method added to the contracts without one would be unusable for every
// principal. These tests make that a red build instead of a surprise.
describe("control-plane access table (#979)", () => {
  const permissions = new Set<string>(CONTROL_PERMISSIONS);

  it("maps every RPC method in the contracts", () => {
    const unmapped = Object.keys(METHODS).filter(
      (method) => !Object.hasOwn(METHOD_PERMISSIONS, method),
    );
    expect(unmapped).toEqual([]);
  });

  it("names no method the contracts do not have", () => {
    const stale = Object.keys(METHOD_PERMISSIONS).filter(
      (method) => !Object.hasOwn(METHODS, method),
    );
    expect(stale).toEqual([]);
  });

  it("uses only known permissions", () => {
    for (const [method, requirement] of Object.entries(METHOD_PERMISSIONS)) {
      expect(
        requirement === ANY_PRINCIPAL || permissions.has(requirement),
        method,
      ).toBe(true);
    }
    for (const permission of Object.values(EVENT_SCOPE_PERMISSIONS)) {
      expect(permissions.has(permission)).toBe(true);
    }
  });

  it("maps every subscription scope kind, the wildcard room included", () => {
    for (const scope of FIXED_EVENT_SCOPES) {
      expect(EVENT_SCOPE_PERMISSIONS[eventScopeKind(scope)]).toBeDefined();
    }
    expect(eventScopeKind("CP-001")).toBe("cp");
    expect(EVENT_SCOPE_PERMISSIONS["*"]).toBe("events:all");
  });

  it("gives every HTTP route an access rule", () => {
    expect(Object.keys(HTTP_ROUTE_ACCESS).sort()).toEqual(
      ["health", "mcp", "metrics", "soap-callback", "static"].sort(),
    );
  });

  it("keeps the elevated operations out of the non-admin presets", () => {
    for (const role of ["viewer", "operator", "editor"] as const) {
      const granted = new Set<string>(ROLE_PRESETS[role]);
      for (const elevated of [
        "server:manage",
        "behavior:code",
        "secrets:manage",
        "events:all",
      ]) {
        expect(granted.has(elevated), `${role} ${elevated}`).toBe(false);
      }
    }
    expect([...ROLE_PRESETS.admin].sort()).toEqual(
      [...CONTROL_PERMISSIONS].sort(),
    );
  });
});
