/* eslint-disable @typescript-eslint/no-explicit-any -- test ack payloads */
import "reflect-metadata";
import { afterEach, describe, expect, it } from "bun:test";
import * as x509 from "@peculiar/x509";
import type { Socket } from "socket.io-client";

import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { TlsRootRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/TlsRootRepository";
import { parseTlsRootPem } from "@ocpp-cp-simulator/core/cp/domain/security/tlsTrustRoot";
import {
  selfSignedRoot,
  subCa,
} from "@ocpp-cp-simulator/core/cp/domain/security/__tests__/certificateFixtures";
import { TLS_ROOT_MAX_STORED } from "@ocpp-cp-simulator/contracts/index";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

x509.cryptoProvider.set(globalThis.crypto as Crypto);

const servers: TestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

async function start(
  options: Parameters<typeof startTestServer>[0] = {},
): Promise<TestServer> {
  const server = await startTestServer(options);
  servers.push(server);
  return server;
}

function rpc(socket: Socket, method: string, params: unknown): Promise<any> {
  return new Promise((resolve) =>
    socket.emit("rpc", { method, params }, resolve),
  );
}

describe("TLS root registry (#1143)", () => {
  it("imports, lists, deduplicates and deletes by fingerprint", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      expect((await rpc(socket, "tls_root.list", {})).result).toEqual([]);

      const first = await rpc(socket, "tls_root.import", { pem: root.pem });
      expect(first.ok).toBe(true);
      expect(first.result.imported).toHaveLength(1);
      expect(first.result.duplicates).toEqual([]);
      const [entry] = first.result.imported;
      expect(entry.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.selfSigned).toBe(true);
      expect(entry.expired).toBe(false);
      // Public data only: no PEM, no key material in the listing.
      expect(JSON.stringify(first.result)).not.toContain("BEGIN");

      // The same certificate as DER, and re-imported as PEM: one root.
      const der = Buffer.from(
        new x509.X509Certificate(root.pem).rawData,
      ).toString("base64");
      const again = await rpc(socket, "tls_root.import", { der });
      expect(again.result.imported).toEqual([]);
      expect(again.result.duplicates).toEqual([entry.fingerprint]);
      expect((await rpc(socket, "tls_root.list", {})).result).toHaveLength(1);

      const gone = await rpc(socket, "tls_root.delete", {
        fingerprint: entry.fingerprint,
      });
      expect(gone.ok).toBe(true);
      expect((await rpc(socket, "tls_root.list", {})).result).toEqual([]);
      const missing = await rpc(socket, "tls_root.delete", {
        fingerprint: entry.fingerprint,
      });
      expect(missing.ok).toBe(false);
      expect(missing.error.code).toBe("not_found");
    } finally {
      socket.disconnect();
    }
  });

  it("refuses private keys, non-CA certificates, bad input and both/neither of pem and der", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const keys = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const keyPem = x509.PemConverter.encode(
      await crypto.subtle.exportKey("pkcs8", keys.privateKey),
      "PRIVATE KEY",
    );
    const leaf = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: "0b",
      name: "CN=Leaf",
      notBefore: new Date(Date.now() - 60_000),
      notAfter: new Date(Date.now() + 60_000),
      signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
      keys,
      extensions: [new x509.BasicConstraintsExtension(false, undefined, true)],
    });
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      for (const params of [
        { pem: `${root.pem}\n${keyPem}` },
        { pem: leaf.toString("pem") },
        { pem: "not a certificate" },
        { der: "AAAA" },
        { der: "!!" },
        {},
        { pem: root.pem, der: "AAAA" },
      ]) {
        const ack = await rpc(socket, "tls_root.import", params);
        expect(ack.ok).toBe(false);
        expect(ack.error.code).toBe("invalid_params");
      }
      // Nothing was stored by any refused call, the good certificate included.
      expect((await rpc(socket, "tls_root.list", {})).result).toEqual([]);
      // A malformed fingerprint is a parameter error, not a lookup.
      const bad = await rpc(socket, "tls_root.delete", { fingerprint: "xyz" });
      expect(bad.error.code).toBe("invalid_params");
    } finally {
      socket.disconnect();
    }
  });

  it("stores a bundle and flags a CA that is not self-signed", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const sub = await subCa("02", "Registry Sub", root);
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      const ack = await rpc(socket, "tls_root.import", {
        pem: `${root.pem}\n${sub.pem}`,
      });
      expect(ack.result.imported.map((r: any) => r.selfSigned).sort()).toEqual([
        false,
        true,
      ]);
    } finally {
      socket.disconnect();
    }
  });

  it("survives a restart with --state-db and keeps the PEM for later use", async () => {
    const root = await selfSignedRoot("01", "Registry Root");
    const db = BunSqliteDatabase.open(":memory:");
    const first = await start({ database: db });
    const socket = await connectTestClient(first);
    let fingerprint: string;
    try {
      const ack = await rpc(socket, "tls_root.import", { pem: root.pem });
      fingerprint = ack.result.imported[0].fingerprint;
    } finally {
      socket.disconnect();
    }
    // A second daemon over the same database sees the root.
    const second = await start({ database: db });
    const socket2 = await connectTestClient(second);
    try {
      const list = await rpc(socket2, "tls_root.list", {});
      expect(list.result.map((r: any) => r.fingerprint)).toEqual([fingerprint]);
    } finally {
      socket2.disconnect();
    }
    const stored = new TlsRootRepository(db).get(fingerprint);
    const [parsed] = await parseTlsRootPem(root.pem, { maxCerts: 1 });
    expect(stored?.pem).toBe(parsed.pem);
  });

  it("refuses an import that would pass the cap, storing none of it", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    const repo = new TlsRootRepository(db);
    const root = await selfSignedRoot("01", "Registry Root");
    const [parsed] = await parseTlsRootPem(root.pem, { maxCerts: 1 });
    for (let i = 0; i < TLS_ROOT_MAX_STORED; i++) {
      repo.add(
        { ...parsed, fingerprint: i.toString(16).padStart(64, "0") },
        "2026-01-01T00:00:00.000Z",
      );
    }
    const server = await start({ database: db });
    const socket = await connectTestClient(server);
    try {
      const ack = await rpc(socket, "tls_root.import", { pem: root.pem });
      expect(ack.ok).toBe(false);
      expect(ack.error.code).toBe("invalid_params");
      expect(repo.count()).toBe(TLS_ROOT_MAX_STORED);
    } finally {
      socket.disconnect();
    }
  });
});
