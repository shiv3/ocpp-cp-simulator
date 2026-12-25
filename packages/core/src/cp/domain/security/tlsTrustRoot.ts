import "reflect-metadata";
import * as x509 from "@peculiar/x509";

x509.cryptoProvider.set(globalThis.crypto as Crypto);

/**
 * A CA certificate offered to the TLS root registry (#1143), checked and
 * normalised. Public material only.
 */
export interface ParsedTlsRoot {
  /** SHA-256 over the DER certificate, lower-case hex. */
  readonly fingerprint: string;
  /** Re-encoded PEM (64-column lines, one certificate). */
  readonly pem: string;
  readonly subject: string;
  readonly issuer: string;
  readonly notBefore: string;
  readonly notAfter: string;
  readonly selfSigned: boolean;
}

export class TlsRootInputError extends Error {}

export interface ParseTlsRootLimits {
  readonly maxCerts: number;
}

const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Every block of `text`, or an error for text a certificate bundle cannot be. */
function pemBlocks(text: string): Array<{ label: string; body: string }> {
  const blocks: Array<{ label: string; body: string }> = [];
  for (const match of text.matchAll(PEM_BLOCK)) {
    blocks.push({ label: match[1], body: match[2] });
  }
  // A "BEGIN" without a matching "END" is malformed, not "no certificate".
  const begins = (text.match(/-----BEGIN /g) ?? []).length;
  if (begins !== blocks.length) {
    throw new TlsRootInputError("malformed PEM: unterminated block");
  }
  return blocks;
}

/**
 * Parses PEM text (one or more certificates) into registry entries. Refuses a
 * private key anywhere in the input, any PEM block that is not a plain
 * CERTIFICATE, a certificate that is not a CA (basicConstraints cA) or whose
 * keyUsage lacks keyCertSign, and more than `limits.maxCerts` certificates.
 * An expired or not-yet-valid root is accepted: the caller reports it.
 */
export async function parseTlsRootPem(
  text: string,
  limits: ParseTlsRootLimits,
): Promise<ParsedTlsRoot[]> {
  if (/PRIVATE KEY-----/.test(text)) {
    throw new TlsRootInputError(
      "the input contains a private key; import public CA certificates only",
    );
  }
  const blocks = pemBlocks(text);
  if (blocks.length === 0) {
    throw new TlsRootInputError("no PEM certificate found");
  }
  if (blocks.length > limits.maxCerts) {
    throw new TlsRootInputError(
      `at most ${limits.maxCerts} certificates per import`,
    );
  }
  const out: ParsedTlsRoot[] = [];
  for (const block of blocks) {
    if (block.label !== "CERTIFICATE") {
      throw new TlsRootInputError(
        `unsupported PEM block "${block.label}"; only CERTIFICATE is accepted`,
      );
    }
    const base64 = block.body.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      throw new TlsRootInputError("malformed PEM: invalid base64");
    }
    out.push(await parseTlsRootDer(Buffer.from(base64, "base64")));
  }
  return out;
}

/** One DER certificate, with the same checks as {@link parseTlsRootPem}. */
export async function parseTlsRootDer(der: Uint8Array): Promise<ParsedTlsRoot> {
  let cert: x509.X509Certificate;
  try {
    cert = new x509.X509Certificate(der);
  } catch {
    throw new TlsRootInputError("malformed certificate");
  }
  const constraints = cert.getExtension(x509.BasicConstraintsExtension);
  if (!constraints?.ca) {
    throw new TlsRootInputError(
      `"${cert.subject}" is not a CA certificate (basicConstraints cA is not set)`,
    );
  }
  const usage = cert.getExtension(x509.KeyUsagesExtension);
  if (usage && (usage.usages & x509.KeyUsageFlags.keyCertSign) === 0) {
    throw new TlsRootInputError(
      `"${cert.subject}" may not sign certificates (keyUsage lacks keyCertSign)`,
    );
  }
  const fingerprint = hex(await crypto.subtle.digest("SHA-256", cert.rawData));
  return {
    fingerprint,
    pem: `${x509.PemConverter.encode(cert.rawData, "CERTIFICATE")}\n`,
    subject: cert.subject,
    issuer: cert.issuer,
    notBefore: cert.notBefore.toISOString(),
    notAfter: cert.notAfter.toISOString(),
    selfSigned: cert.subject === cert.issuer,
  };
}

/** True when `now` is outside the certificate's validity period. */
export function isOutsideValidity(
  root: Pick<ParsedTlsRoot, "notBefore" | "notAfter">,
  now: Date,
): boolean {
  return (
    now.getTime() < Date.parse(root.notBefore) ||
    now.getTime() > Date.parse(root.notAfter)
  );
}
