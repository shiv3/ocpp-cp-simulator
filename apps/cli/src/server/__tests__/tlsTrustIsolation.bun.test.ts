/* eslint-disable @typescript-eslint/no-explicit-any -- test ack payloads */
import "reflect-metadata";
import { afterEach, describe, expect, it } from "bun:test";
import * as x509 from "@peculiar/x509";
import type { Socket } from "socket.io-client";

import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { tcpPort } from "@ocpp-cp-simulator/core/test/bunServe";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

/**
 * #1146: per-charge-point TLS trust (#1144) through the daemon's own transport.
 * Two independent PKIs (A, B) and an unrelated one (U), locally generated; two
 * WSS CSMS fixtures (a chain anchored in A, one in B). No external network.
 */

x509.cryptoProvider.set(globalThis.crypto as Crypto);

const EC = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;

interface Pki {
  readonly rootPem: string;
  readonly fingerprint: string;
  /** A server certificate for `dns`, issued by this PKI's root. */
  serverFor(dns: string): Promise<{ cert: string; key: string }>;
}

async function makePki(name: string): Promise<Pki> {
  const keys = await crypto.subtle.generateKey(EC, true, ["sign", "verify"]);
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: `CN=${name} Root`,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 86_400_000),
    signingAlgorithm: EC,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true),
    ],
  });
  const fingerprint = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", root.rawData)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  return {
    rootPem: root.toString("pem"),
    fingerprint,
    async serverFor(dns) {
      const leafKeys = await crypto.subtle.generateKey(EC, true, [
        "sign",
        "verify",
      ]);
      const cert = await x509.X509CertificateGenerator.create({
        serialNumber: "02",
        subject: `CN=${dns}`,
        issuer: root.subject,
        notBefore: new Date(Date.now() - 60_000),
        notAfter: new Date(Date.now() + 86_400_000),
        signingAlgorithm: EC,
        publicKey: leafKeys.publicKey,
        signingKey: keys.privateKey,
        extensions: [
          new x509.BasicConstraintsExtension(false, undefined, true),
          new x509.ExtendedKeyUsageExtension(
            [x509.ExtendedKeyUsage.serverAuth],
            true,
          ),
          new x509.SubjectAlternativeNameExtension([
            { type: "dns", value: dns },
          ]),
        ],
      });
      return {
        cert: cert.toString("pem"),
        key: x509.PemConverter.encode(
          await crypto.subtle.exportKey("pkcs8", leafKeys.privateKey),
          "PRIVATE KEY",
        ),
      };
    },
  };
}

/** A WSS CSMS that records which charge point ids completed a handshake. */
function csms(tls: { cert: string; key: string }) {
  const connected = new Set<string>();
  const server = Bun.serve<{ id: string }>({
    port: 0,
    hostname: "127.0.0.1",
    tls,
    fetch(req, srv) {
      const id = new URL(req.url).pathname.split("/").pop() ?? "";
      const ok = srv.upgrade(req, {
        data: { id },
        headers: { "Sec-WebSocket-Protocol": "ocpp1.6" },
      });
      return ok ? undefined : new Response("no", { status: 426 });
    },
    websocket: {
      open(ws) {
        connected.add(ws.data.id);
      },
      message() {},
    },
  });
  return {
    port: tcpPort(server),
    connected,
    stop: () => server.stop(true),
  };
}

const servers: TestServer[] = [];
const csmsList: Array<{ stop: () => unknown }> = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (csmsList.length > 0) await csmsList.pop()?.stop();
});

function rpc(socket: Socket, method: string, params: unknown): Promise<any> {
  return new Promise((resolve) =>
    socket.emit("rpc", { method, params }, resolve),
  );
}

async function until(
  condition: () => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(25);
  }
}

interface Fixture {
  readonly daemon: TestServer;
  readonly socket: Socket;
  readonly A: Pki;
  readonly B: Pki;
  readonly U: Pki;
  readonly csmsA: ReturnType<typeof csms>;
  readonly csmsB: ReturnType<typeof csms>;
  readonly fp: { A: string; B: string; U: string };
  create(
    cpId: string,
    port: number,
    tlsTrust: unknown,
    extra?: Record<string, unknown>,
  ): Promise<any>;
}

async function fixture(
  options: Parameters<typeof startTestServer>[0] = {},
): Promise<Fixture> {
  const [A, B, U] = await Promise.all([
    makePki("A"),
    makePki("B"),
    makePki("U"),
  ]);
  const csmsA = csms(await A.serverFor("localhost"));
  const csmsB = csms(await B.serverFor("localhost"));
  csmsList.push(csmsA, csmsB);
  const daemon = await startTestServer(options);
  servers.push(daemon);
  const socket = await connectTestClient(daemon);
  for (const pki of [A, B, U]) {
    const ack = await rpc(socket, "tls_root.import", { pem: pki.rootPem });
    expect(ack.ok).toBe(true);
  }
  return {
    daemon,
    socket,
    A,
    B,
    U,
    csmsA,
    csmsB,
    fp: { A: A.fingerprint, B: B.fingerprint, U: U.fingerprint },
    create: (cpId, port, tlsTrust, extra = {}) =>
      rpc(socket, "cp.create", {
        cpId,
        wsUrl: `wss://localhost:${port}/ocpp`,
        connectors: 1,
        vendor: "Acme",
        model: "T1",
        securityProfile: 2,
        authorizationKey: "0123456789abcdef",
        ...(tlsTrust === undefined ? {} : { tlsTrust }),
        ...extra,
      }),
  };
}

describe("per-charge-point TLS trust (#1144, #1146)", () => {
  it("isolates concurrent charge points that trust different roots", async () => {
    const f = await fixture();
    const trusts: Record<string, unknown> = {
      onlyA: { mode: "custom-only", rootFingerprints: [f.fp.A] },
      onlyB: { mode: "custom-only", rootFingerprints: [f.fp.B] },
      both: { mode: "custom-only", rootFingerprints: [f.fp.A, f.fp.B] },
      unrelated: { mode: "custom-only", rootFingerprints: [f.fp.U] },
      // The runtime's own public roots: neither private root is among them.
      defaults: { mode: "default" },
    };
    const expected = {
      onlyA: { A: true, B: false },
      onlyB: { A: false, B: true },
      both: { A: true, B: true },
      unrelated: { A: false, B: false },
      defaults: { A: false, B: false },
    } as const;
    // Everything is created and dialled at once.
    const creates: Array<Promise<any>> = [];
    for (const name of Object.keys(trusts)) {
      creates.push(
        f.create(`${name}-A`, f.csmsA.port, trusts[name], {
          autoConnect: true,
        }),
        f.create(`${name}-B`, f.csmsB.port, trusts[name], {
          autoConnect: true,
        }),
      );
    }
    for (const ack of await Promise.all(creates)) expect(ack.ok).toBe(true);

    const wantA = Object.entries(expected)
      .filter(([, e]) => e.A)
      .map(([n]) => `${n}-A`);
    const wantB = Object.entries(expected)
      .filter(([, e]) => e.B)
      .map(([n]) => `${n}-B`);
    await until(
      () =>
        wantA.every((id) => f.csmsA.connected.has(id)) &&
        wantB.every((id) => f.csmsB.connected.has(id)),
    );
    // Let the refused ones make their attempts, then check nothing else got in.
    await Bun.sleep(1_000);
    expect([...f.csmsA.connected].sort()).toEqual([...wantA].sort());
    expect([...f.csmsB.connected].sort()).toEqual([...wantB].sort());
  });

  it("answers the same question through cp.probe, without creating anything", async () => {
    const f = await fixture();
    const probe = (port: number, tlsTrust: unknown) =>
      rpc(f.socket, "cp.probe", {
        cpId: "probe-cp",
        wsUrl: `wss://localhost:${port}/ocpp`,
        connectors: 1,
        vendor: "Acme",
        model: "T1",
        securityProfile: 2,
        authorizationKey: "0123456789abcdef",
        tlsTrust,
      });
    const onlyA = { mode: "custom-only", rootFingerprints: [f.fp.A] };
    const ok = await probe(f.csmsA.port, onlyA);
    expect(ok.result.ok).toBe(true);
    const refused = await probe(f.csmsB.port, onlyA);
    expect(refused.result.ok).toBe(false);
    // Bun 1.4.3 closes with a blank 1015, which names no cause; 1.4.4 and
    // later say "untrusted certificate" (#1034). Either way it is a TLS stage.
    expect(refused.result.stage).toBe("tls");
    expect(["tls_untrusted_certificate", "tls_failed"]).toContain(
      refused.result.code,
    );
    // Hostname verification stays on: the right root, the wrong name.
    const wrongName = csms(await f.A.serverFor("other.example"));
    csmsList.push(wrongName);
    const mismatch = await probe(wrongName.port, onlyA);
    expect(mismatch.result.ok).toBe(false);
    expect(mismatch.result.stage).toBe("tls");
    expect((await rpc(f.socket, "cp.list", {})).result).toEqual([]);
  });

  it("applies a changed trust on the next connection, without a restart", async () => {
    const f = await fixture();
    const onlyB = { mode: "custom-only", rootFingerprints: [f.fp.B] };
    expect((await f.create("mover", f.csmsA.port, onlyB)).ok).toBe(true);
    // Not connected under B's trust.
    await rpc(f.socket, "cp.bulk", {
      labels: {},
      action: "connect",
    });
    await Bun.sleep(500);
    expect(f.csmsA.connected.has("mover")).toBe(false);

    const update = await rpc(f.socket, "cp.update", {
      cpId: "mover",
      wsUrl: `wss://localhost:${f.csmsA.port}/ocpp`,
      connectors: 1,
      vendor: "Acme",
      model: "T1",
      tlsTrust: { mode: "custom-only", rootFingerprints: [f.fp.A] },
      autoConnect: true,
    });
    expect(update.ok).toBe(true);
    await until(() => f.csmsA.connected.has("mover"));
  });

  it("keeps the choice on an update that omits it, and `default` takes it back", async () => {
    const f = await fixture();
    const onlyA = { mode: "custom-only", rootFingerprints: [f.fp.A] };
    await f.create("keeper", f.csmsA.port, onlyA);
    const common = {
      cpId: "keeper",
      wsUrl: `wss://localhost:${f.csmsA.port}/ocpp`,
      connectors: 1,
      vendor: "Acme",
      model: "T1",
      autoConnect: true,
    };
    // Omitted: still trusts A, so it connects.
    expect((await rpc(f.socket, "cp.update", common)).ok).toBe(true);
    await until(() => f.csmsA.connected.has("keeper"));
    f.csmsA.connected.clear();
    // Back to the defaults: the private root is no longer trusted.
    expect(
      (
        await rpc(f.socket, "cp.update", {
          ...common,
          tlsTrust: { mode: "default" },
        })
      ).ok,
    ).toBe(true);
    await Bun.sleep(800);
    expect(f.csmsA.connected.has("keeper")).toBe(false);
  });

  it("refuses a choice it cannot honour, and a delete of a root in use", async () => {
    const f = await fixture();
    const refused = [
      { mode: "custom-only" },
      { mode: "custom-only", rootFingerprints: [] },
      { mode: "custom-only", rootFingerprints: ["0".repeat(64)] },
      { mode: "default", rootFingerprints: [f.fp.A] },
    ];
    for (const trust of refused) {
      const ack = await f.create("bad", f.csmsA.port, trust);
      expect(ack.ok).toBe(false);
      expect(ack.error.code).toBe("invalid_params");
    }
    const both = await f.create(
      "bad",
      f.csmsA.port,
      { mode: "custom-only", rootFingerprints: [f.fp.A] },
      { tlsCaPath: "/nonexistent.pem" },
    );
    expect(both.error.code).toBe("invalid_params");
    expect((await rpc(f.socket, "cp.list", {})).result).toEqual([]);

    await f.create("user", f.csmsA.port, {
      mode: "custom-only",
      rootFingerprints: [f.fp.A],
    });
    const inUse = await rpc(f.socket, "tls_root.delete", {
      fingerprint: f.fp.A,
    });
    expect(inUse.ok).toBe(false);
    expect(inUse.error.code).toBe("invalid_params");
    expect(inUse.error.message).toContain("user");
    // An unreferenced root can go.
    expect(
      (await rpc(f.socket, "tls_root.delete", { fingerprint: f.fp.B })).ok,
    ).toBe(true);
  });

  it("restores the choice after a restart", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    const f = await fixture({ database: db });
    await f.create("survivor", f.csmsA.port, {
      mode: "custom-only",
      rootFingerprints: [f.fp.A],
    });
    await f.create("stranger", f.csmsA.port, {
      mode: "custom-only",
      rootFingerprints: [f.fp.B],
    });
    f.socket.disconnect();
    await servers.pop()?.close();

    const again = await startTestServer({ database: db });
    servers.push(again);
    expect([...again.restored].sort()).toEqual(["stranger", "survivor"]);
    await until(() => f.csmsA.connected.has("survivor"));
    await Bun.sleep(800);
    expect(f.csmsA.connected.has("stranger")).toBe(false);
  });

  it("fails closed on a stored choice it cannot read: not restored, not connected, row untouched", async () => {
    const db = BunSqliteDatabase.open(":memory:");
    const f = await fixture({ database: db });
    await f.create("survivor", f.csmsA.port, {
      mode: "custom-only",
      rootFingerprints: [f.fp.A],
    });
    const bad: Record<string, string> = {
      "bad-json": "{",
      "bad-mode": '{"mode":"other"}',
      "no-list": '{"mode":"custom-only"}',
      "empty-list": '{"mode":"custom-only","rootFingerprints":[]}',
      "not-strings": '{"mode":"custom-only","rootFingerprints":[1,2]}',
      "not-an-object": '"custom-only"',
      "an-array": "[]",
      "empty-text": "",
    };
    for (const id of Object.keys(bad)) {
      await f.create(id, f.csmsA.port, {
        mode: "custom-only",
        rootFingerprints: [f.fp.A],
      });
    }
    f.socket.disconnect();
    await servers.pop()?.close();
    f.csmsA.connected.clear();
    for (const [id, value] of Object.entries(bad)) {
      db.run("UPDATE charge_points SET tls_trust = ? WHERE cp_id = ?", [
        value,
        id,
      ]);
    }

    const again = await startTestServer({ database: db });
    servers.push(again);
    expect(again.restored).toEqual(["survivor"]);
    await until(() => f.csmsA.connected.has("survivor"));
    await Bun.sleep(800);
    for (const id of Object.keys(bad)) {
      expect(f.csmsA.connected.has(id)).toBe(false);
      const row = db.get<{ tls_trust: string | null }>(
        "SELECT tls_trust FROM charge_points WHERE cp_id = ?",
        [id],
      );
      expect(row?.tls_trust).toBe(bad[id]);
    }
    // No other path brings one up without the roots it was pinned to.
    const socket = await connectTestClient(again.url);
    for (const id of Object.keys(bad)) {
      const answer = await new Promise<any>((resolve) =>
        socket.emit(
          "rpc",
          { method: "connect", params: { cpId: id } },
          resolve,
        ),
      );
      expect(answer.ok).toBe(false);
    }
    socket.disconnect();
  });
});
