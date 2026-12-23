import { OcppSecurityProfileConfigError } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import {
  resolveTlsTrustCa,
  TlsTrustError,
  type TlsTrustConfig,
} from "@ocpp-cp-simulator/core/cp/domain/security/tlsTrust";
import type { ChargePointInitOptions } from "../../types";

/** The registry lookup `withTlsTrust` needs: a root's PEM by fingerprint. */
export interface TlsRootLookup {
  get(fingerprint: string): { readonly pem: string } | null;
}

/**
 * Turns a charge point's `tlsTrust` (#1144) into the `tls.ca` bundle the
 * transport already consumes. `default` removes any CA the init carried from
 * an earlier choice (so switching back really returns to the runtime's own
 * roots); `custom-only` replaces it with the selected roots. Nothing else in
 * `tls` (client certificate, key, serverName) is touched, and nothing is read
 * or changed globally.
 *
 * Refused as {@link OcppSecurityProfileConfigError} (`invalid_params` with the
 * message intact): a `tlsCaPath` alongside (no silent merge), an empty
 * `custom-only`, an unknown fingerprint.
 */
export function withTlsTrust(
  init: ChargePointInitOptions,
  roots: TlsRootLookup,
): ChargePointInitOptions {
  if (!init.tlsTrust) return init;
  if (init.tlsCaPath) {
    throw new OcppSecurityProfileConfigError(
      "tlsTrust and tlsCaPath both choose the CA; send one of them " +
        '(tlsTrust { "mode": "default" } clears an earlier choice).',
    );
  }
  const ca = resolveTrustCa(init.tlsTrust, roots);
  const { ca: _earlier, ...rest } = init.tls ?? {};
  void _earlier;
  const tls = ca ? { ...rest, ca } : rest;
  return {
    ...init,
    tls: Object.keys(tls).length > 0 ? tls : undefined,
  };
}

/** The PEM bundle of a trust choice, or `undefined` for `default`; refusals
 *  are {@link OcppSecurityProfileConfigError}s (`invalid_params`). */
export function resolveTrustCa(
  trust: TlsTrustConfig,
  roots: TlsRootLookup,
): string | undefined {
  try {
    return resolveTlsTrustCa(
      trust,
      (fingerprint) => roots.get(fingerprint)?.pem ?? null,
    );
  } catch (err) {
    if (err instanceof TlsTrustError) {
      throw new OcppSecurityProfileConfigError(err.message);
    }
    throw err;
  }
}
