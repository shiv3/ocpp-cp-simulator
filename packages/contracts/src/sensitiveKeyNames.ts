// The key-name rules shared by `redaction.ts` and `xmlRedaction.ts`.
export const REDACTED_VALUE = "[redacted]";

export const SENSITIVE_KEY_NAMES = new Set([
  "apikey",
  // 2.0.1 / 2.1 SetNetworkProfile `connectionData.apn.apnPassword` (#401).
  "apnpassword",
  "authorizationkey",
  // 2.1 SetNetworkProfile `connectionData.basicAuthPassword` (#401), and the
  // 2.0.1 `BasicAuthPassword` variable (#396).
  "basicauthpassword",
  "password",
  "privatekey",
  // 2.0.1 / 2.1 SetNetworkProfile `connectionData.apn.simPin`, an integer
  // (#401).
  "simpin",
  "tlskey",
]);

/** `AuthorizationKey`, `authorization_key` and `authorization-key` alike. */
export function normalizeKeyName(key: string): string {
  return key.replace(/[-_]/g, "").toLowerCase();
}

export function isSensitiveKeyName(key: string): boolean {
  return SENSITIVE_KEY_NAMES.has(normalizeKeyName(key));
}

/** The text redactor's name rule: `apiPassword` as well as `password`. */
export function endsWithSensitiveKeyName(key: string): boolean {
  const normalized = normalizeKeyName(key);
  return [...SENSITIVE_KEY_NAMES].some((name) => normalized.endsWith(name));
}
