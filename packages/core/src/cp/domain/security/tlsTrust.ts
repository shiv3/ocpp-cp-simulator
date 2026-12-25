/**
 * A charge point's choice of TLS trust anchors (#1144).
 *
 * - `default`: nothing configured here; the runtime's own roots (and whatever
 *   the process environment adds) verify the CSMS, exactly as before the
 *   option existed.
 * - `custom-only`: the selected registry roots **replace** the defaults. Both
 *   runtimes treat a `ca` option as a replacement (measured in
 *   docs/analyses/per-charge-point-tls-trust.md), so there is no fallback.
 *
 * Hostname verification is never part of this choice.
 */
export const TLS_TRUST_MODES = ["default", "custom-only"] as const;
export type TlsTrustMode = (typeof TLS_TRUST_MODES)[number];

export interface TlsTrustConfig {
  readonly mode: TlsTrustMode;
  /** SHA-256 fingerprints of registry roots; required for `custom-only`,
   *  absent for `default`. */
  readonly rootFingerprints?: string[];
}

/** Most roots one charge point may select. */
export const TLS_TRUST_MAX_ROOTS = 64;

export class TlsTrustError extends Error {}

/**
 * The PEM bundle a trust choice resolves to, or `undefined` for `default`.
 * The roots are ordered by fingerprint, so charge points that select the same
 * roots hand the runtime the identical string (it caches per distinct string).
 * Throws {@link TlsTrustError} for a malformed choice or an unknown root.
 */
export function resolveTlsTrustCa(
  trust: TlsTrustConfig,
  pemOf: (fingerprint: string) => string | null,
): string | undefined {
  const roots = trust.rootFingerprints ?? [];
  if (trust.mode === "default") {
    if (roots.length > 0) {
      throw new TlsTrustError(
        'tlsTrust mode "default" takes no rootFingerprints; use "custom-only" to select roots',
      );
    }
    return undefined;
  }
  if (roots.length === 0) {
    throw new TlsTrustError(
      'tlsTrust mode "custom-only" needs at least one root fingerprint',
    );
  }
  if (roots.length > TLS_TRUST_MAX_ROOTS) {
    throw new TlsTrustError(
      `tlsTrust selects at most ${TLS_TRUST_MAX_ROOTS} roots`,
    );
  }
  const unique = [...new Set(roots)].sort();
  const pems: string[] = [];
  for (const fingerprint of unique) {
    const pem = pemOf(fingerprint);
    if (pem === null) {
      throw new TlsTrustError(
        `tlsTrust names a root that is not in the registry: ${fingerprint}`,
      );
    }
    pems.push(pem.endsWith("\n") ? pem : `${pem}\n`);
  }
  return pems.join("");
}

/**
 * The stored form: JSON, or null/absent for "no choice made" (`undefined`).
 * Anything else that cannot be read as a valid choice throws
 * {@link TlsTrustError}: the caller must not connect that station without
 * the roots it was pinned to (a `custom-only` row must never degrade to the
 * runtime's default roots), and must leave the stored row untouched.
 */
export function parseStoredTlsTrust(
  raw: string | null | undefined,
): TlsTrustConfig | undefined {
  if (raw === null || raw === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new TlsTrustError("the stored value is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TlsTrustError("the stored value is not an object");
  }
  const { mode, rootFingerprints } = value as Record<string, unknown>;
  if (!(TLS_TRUST_MODES as readonly unknown[]).includes(mode)) {
    throw new TlsTrustError(
      `the stored mode ${JSON.stringify(mode)} is not known to this build`,
    );
  }
  if (rootFingerprints !== undefined) {
    if (
      !Array.isArray(rootFingerprints) ||
      !rootFingerprints.every((f) => typeof f === "string")
    ) {
      throw new TlsTrustError(
        "the stored rootFingerprints is not a list of strings",
      );
    }
  }
  if (
    mode === "custom-only" &&
    (!Array.isArray(rootFingerprints) || rootFingerprints.length === 0)
  ) {
    throw new TlsTrustError('the stored "custom-only" choice lists no roots');
  }
  return {
    mode: mode as TlsTrustMode,
    ...(rootFingerprints !== undefined
      ? { rootFingerprints: rootFingerprints as string[] }
      : {}),
  };
}
