import { z } from "zod";
import { ARRAY_1000, STR_256, STR_64K } from "./limits";

/**
 * The shared TLS root registry (#1143): public CA certificates a daemon keeps
 * so charge points can later trust a chosen subset of them (#1144). Public
 * material only; a private key is refused at import.
 */

/** Largest PEM text, or base64 DER, one import call may carry. */
export const TLS_ROOT_IMPORT_MAX_CHARS = 262_144;
/** Most certificates one import call may carry. */
export const TLS_ROOT_IMPORT_MAX_CERTS = 64;
/** Most roots a daemon stores. */
export const TLS_ROOT_MAX_STORED = 256;

/** SHA-256 over the DER certificate, 64 lower-case hex characters. */
export const tlsRootFingerprintSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "fingerprint must be 64 lower-case hex characters");

/** A charge point's trust choice (#1144); see `resolveTlsTrustCa`. */
export const tlsTrustSchema = z
  .object({
    mode: z.enum(["default", "custom-only"]),
    rootFingerprints: z.array(tlsRootFingerprintSchema).max(64).optional(),
  })
  .strict();
export type TlsTrustWire = z.infer<typeof tlsTrustSchema>;

export const tlsRootSchema = z.object({
  fingerprint: tlsRootFingerprintSchema,
  subject: STR_64K,
  issuer: STR_64K,
  /** ISO instants. */
  notBefore: STR_256,
  notAfter: STR_256,
  /** Subject equals issuer. A non-self-signed CA is stored but only verifies
   *  connections where the runtime accepts a partial chain. */
  selfSigned: z.boolean(),
  /** Outside its validity period right now. Kept: an expired root is a useful
   *  negative fixture. */
  expired: z.boolean(),
  createdAt: STR_256,
});
export type TlsRoot = z.infer<typeof tlsRootSchema>;

/** Exactly one of `pem` and `der`; the daemon refuses anything else. */
export const tlsRootImportParamsSchema = z.object({
  /** One or more PEM certificates (a bundle). */
  pem: z.string().max(TLS_ROOT_IMPORT_MAX_CHARS).optional(),
  /** One DER certificate, base64. */
  der: z.string().max(TLS_ROOT_IMPORT_MAX_CHARS).optional(),
});

export const tlsRootImportResultSchema = z.object({
  /** Roots stored by this call. */
  imported: ARRAY_1000(tlsRootSchema),
  /** Fingerprints that were already stored (nothing changed for them). */
  duplicates: ARRAY_1000(tlsRootFingerprintSchema),
});
export type TlsRootImportResult = z.infer<typeof tlsRootImportResultSchema>;
