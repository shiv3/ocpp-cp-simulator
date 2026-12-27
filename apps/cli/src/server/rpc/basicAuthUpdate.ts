import type { ChargePointInitOptions } from "../../types";

/**
 * A `cp.update` that sends a Basic Auth user without a password (or the
 * reverse) keeps the stored half, so the secret is not asked for again.
 */
export function keepStoredBasicAuthSecret(
  merged: Record<string, unknown>,
  stored: ChargePointInitOptions["basicAuth"],
): void {
  const sent = merged.basicAuth;
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return;
  if (!stored) return;
  const basicAuth = { ...(sent as Record<string, unknown>) };
  if (
    typeof basicAuth.password !== "string" ||
    basicAuth.password.length === 0
  ) {
    basicAuth.password = stored.password;
  }
  if (typeof basicAuth.username !== "string") {
    basicAuth.username = stored.username;
  }
  merged.basicAuth = basicAuth;
}
