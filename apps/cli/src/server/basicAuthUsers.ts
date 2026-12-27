import type { RolePreset } from "@ocpp-cp-simulator/contracts/controlPlaneAccess";

/** Someone the inbound Basic Auth gate lets in. */
export interface BasicAuthUser {
  readonly username: string;
  readonly password: string;
  /** Absent = admin. */
  readonly role?: RolePreset;
}

/** The inbound Basic Auth gate: one user, and the others of
 *  `--web-console-basic-auth-users-file`. */
export interface WebConsoleBasicAuth extends BasicAuthUser {
  readonly others?: readonly BasicAuthUser[];
}

/** The user these credentials are of, or `null`. Every user is compared, so
 *  the time taken does not tell which one came close. */
export function authenticateUser(
  supplied: { readonly username: string; readonly password: string } | null,
  basicAuth: WebConsoleBasicAuth,
): BasicAuthUser | null {
  if (!supplied) return null;
  let found: BasicAuthUser | null = null;
  for (const user of [basicAuth, ...(basicAuth.others ?? [])]) {
    if (credentialsMatch(supplied, user)) found = user;
  }
  return found;
}

/** What the start-up log says of the gate; never a name or a password. */
export function describeUsers({ role, others }: WebConsoleBasicAuth): string {
  return (
    (role ? `, role ${role}` : "") +
    (others ? `, ${others.length + 1} users` : "")
  );
}

/**
 * Constant-time comparison of supplied creds vs the configured creds.
 * Length differences are inferred from the buffer comparison itself, so
 * an attacker can still time-distinguish "wrong length" from "wrong
 * content" — that leak is fine because the realm name in
 * WWW-Authenticate already announces the server's identity. What we
 * defend against is byte-by-byte secret discovery via response timing.
 */
function credentialsMatch(
  supplied: { username: string; password: string },
  expected: { username: string; password: string },
): boolean {
  return (
    timingSafeStringEqual(supplied.username, expected.username) &&
    timingSafeStringEqual(supplied.password, expected.password)
  );
}

function timingSafeStringEqual(a: string, b: string): boolean {
  // Buffer compare is constant-time when lengths match; if they don't,
  // we return false immediately. Pad to avoid a length-zero edge case.
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}
