import "reflect-metadata";
import { describe, expect, it } from "bun:test";
import * as x509 from "@peculiar/x509";

import {
  isOutsideValidity,
  parseTlsRootDer,
  parseTlsRootPem,
  TlsRootInputError,
} from "../tlsTrustRoot";
import { selfSignedRoot, subCa } from "./certificateFixtures";

x509.cryptoProvider.set(globalThis.crypto as Crypto);

const LIMITS = { maxCerts: 4 };
const EC = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

async function selfSigned(
  extensions: x509.Extension[],
  notAfter = new Date(Date.now() + 86_400_000),
): Promise<string> {
  const keys = await crypto.subtle.generateKey(EC, true, ["sign", "verify"]);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "0a",
    name: "CN=Plain",
    notBefore: new Date(Date.now() - 60_000),
    notAfter,
    signingAlgorithm: EC,
    keys,
    extensions,
  });
  return cert.toString("pem");
}

async function privateKeyPem(): Promise<string> {
  const keys = await crypto.subtle.generateKey(EC, true, ["sign", "verify"]);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  return `${x509.PemConverter.encode(pkcs8, "PRIVATE KEY")}\n`;
}

describe("parseTlsRootPem (#1143)", () => {
  it("normalises a CA certificate and fingerprints its DER", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const [parsed] = await parseTlsRootPem(`\n${root.pem}\n`, LIMITS);
    const cert = new x509.X509Certificate(root.pem);
    const der = new Uint8Array(
      await crypto.subtle.digest("SHA-256", cert.rawData),
    );
    expect(parsed.fingerprint).toBe(
      Array.from(der, (b) => b.toString(16).padStart(2, "0")).join(""),
    );
    expect(parsed.selfSigned).toBe(true);
    expect(parsed.subject).toContain("CN=Registry Root");
    expect(parsed.pem.startsWith("-----BEGIN CERTIFICATE-----\n")).toBe(true);
    // The same certificate re-encoded fingerprints identically.
    const [again] = await parseTlsRootPem(parsed.pem, LIMITS);
    expect(again.fingerprint).toBe(parsed.fingerprint);
  });

  it("reads a DER certificate to the same fingerprint as its PEM", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const [fromPem] = await parseTlsRootPem(root.pem, LIMITS);
    const fromDer = await parseTlsRootDer(
      new Uint8Array(new x509.X509Certificate(root.pem).rawData),
    );
    expect(fromDer.fingerprint).toBe(fromPem.fingerprint);
  });

  it("accepts a bundle and a CA that is not self-signed, flagging it", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const sub = await subCa("02", "Registry Sub", root);
    const parsed = await parseTlsRootPem(`${root.pem}\n${sub.pem}`, LIMITS);
    expect(parsed.map((p) => p.selfSigned)).toEqual([true, false]);
  });

  it("refuses a private key, even next to a certificate", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    await expect(
      parseTlsRootPem(`${root.pem}\n${await privateKeyPem()}`, LIMITS),
    ).rejects.toThrow(/private key/);
  });

  it("refuses a certificate that is not a CA", async () => {
    const leaf = await selfSigned([
      new x509.BasicConstraintsExtension(false, undefined, true),
    ]);
    await expect(parseTlsRootPem(leaf, LIMITS)).rejects.toThrow(/not a CA/);
    const noConstraints = await selfSigned([]);
    await expect(parseTlsRootPem(noConstraints, LIMITS)).rejects.toThrow(
      /not a CA/,
    );
  });

  it("refuses a CA whose keyUsage cannot sign certificates", async () => {
    const pem = await selfSigned([
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
    ]);
    await expect(parseTlsRootPem(pem, LIMITS)).rejects.toThrow(/keyCertSign/);
  });

  it("refuses malformed, empty, foreign and oversized input", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    await expect(parseTlsRootPem("", LIMITS)).rejects.toThrow(
      /no PEM certificate/,
    );
    await expect(
      parseTlsRootPem("-----BEGIN CERTIFICATE-----\nAAAA", LIMITS),
    ).rejects.toThrow(/unterminated/);
    await expect(
      parseTlsRootPem(
        "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
        LIMITS,
      ),
    ).rejects.toThrow(TlsRootInputError);
    await expect(
      parseTlsRootPem(
        "-----BEGIN CERTIFICATE-----\n!!!!\n-----END CERTIFICATE-----",
        LIMITS,
      ),
    ).rejects.toThrow(/base64/);
    await expect(
      parseTlsRootPem(
        "-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----",
        LIMITS,
      ),
    ).rejects.toThrow(/unsupported PEM block/);
    await expect(
      parseTlsRootPem(Array(5).fill(root.pem).join("\n"), LIMITS),
    ).rejects.toThrow(/at most 4/);
  });

  it("keeps an expired root and reports it as outside its validity", async () => {
    const pem = await selfSigned(
      [new x509.BasicConstraintsExtension(true, undefined, true)],
      new Date(Date.now() - 1000),
    );
    const [parsed] = await parseTlsRootPem(pem, LIMITS);
    expect(isOutsideValidity(parsed, new Date())).toBe(true);
    expect(isOutsideValidity(parsed, new Date(Date.now() - 30_000))).toBe(
      false,
    );
  });
});
