import "reflect-metadata";
import * as x509 from "@peculiar/x509";

import {
  NoopCertificateRepository,
  type CertificateRepository,
  type StoredCertificate,
} from "../persistence/CertificateRepository";
import {
  bytesEqual,
  certificateHashDataEquals,
  computeCertificateHashData,
  ocspResponderUrl,
  type CertificateHashData,
  type OcspRequestData,
} from "./certificateHash";
import type {
  InstalledCertificateQuery,
  RootCertificateUse,
  SignedCertificateUse,
} from "./certificateUse";
import { checkSignedChain } from "./signedChainChecks";
import { generateCsr, type CsrGenerationOptions } from "./csr";
import { realClock } from "../../shared/clock";
import type { SimClock } from "../../shared/clock";
import type {
  ApplySignedChainOutcome,
  CachedOcspResponse,
  CertificateHashDataLike,
  CertificateStoreJson,
  DeleteCertificateOutcome,
  InstallRootCertificateOptions,
  InstallRootCertificateOutcome,
  InstalledCertificateIds,
  InstalledRootCertificate,
  StoredCertificateChain,
  TlsClientIdentity,
} from "./certificateStoreTypes";
import {
  hierarchyRootUse,
  isPromiseLike,
  rowToEntry,
  subjectOf,
  type Entry,
} from "./certificateStoreRows";

x509.cryptoProvider.set(globalThis.crypto as Crypto);

export * from "./certificateStoreTypes";

interface PendingCsr {
  readonly pem: string;
  /** DER SubjectPublicKeyInfo of the CSR, compared with a returned leaf. */
  readonly publicKey: Uint8Array;
  /** The key pair's private half, when the store generated the CSR (#537).
   *  Memory-only; absent for a CSR forwarded by the caller. */
  readonly privateKey?: CryptoKey;
}

/**
 * The station's certificate state (OCPP 1.6 Security Whitepaper, 2.0.1 and
 * 2.1 use cases A02/A03 and M03-M05), in version-neutral terms. Transport
 * adapters map the wire enums onto {@link RootCertificateUse} /
 * {@link SignedCertificateUse} and the outcomes onto their own statuses.
 *
 * Installed roots and signed chains are stored through a
 * {@link CertificateRepository} (state persistence, #456, #878): the
 * `certificates` table when the charge point has a database, nothing (kept
 * in memory) otherwise. Pending CSRs are memory-only: the key pair behind a CSR
 * does not survive a restart, and A02.FR.17 has the station send a new CSR
 * when no CertificateSigned arrives for the previous one.
 *
 * Private keys (A02.FR.05: they never leave the station): `generateNewCsr`
 * keeps the generated private key in memory with the pending CSR. When the
 * signed chain is accepted, the key stays bound to that chain's leaf, so
 * the station can present it as its TLS client identity (#537,
 * {@link tlsClientIdentity}). Neither is ever persisted or serialized; a
 * restart loses both. A returned chain is matched to its CSR by public key.
 *
 * Ordering: installs and signed-chain updates hash asynchronously, so they
 * run one at a time through {@link runExclusive}. A transport handler that
 * reads or deletes runs its work through `runExclusive` too, so a query
 * issued after an install observes that install even though the transport
 * dispatches CALLs without waiting for each other.
 */
export class CertificateStore {
  #entries: Entry[] = [];
  #pendingCsrs = new Map<SignedCertificateUse, PendingCsr>();
  /** Private keys of accepted chains, by leaf PEM (#537). Memory-only. */
  #chainKeys = new Map<string, CryptoKey>();
  #nextSeq = 1;
  /** Settles once every operation queued so far has completed. */
  #tail: Promise<void> = Promise.resolve();
  #pendingOperations = 0;
  #listeners = new Set<() => void>();
  #ocspResponses: {
    hash: CertificateHashDataLike;
    ocspResult: string;
    cachedAt: string;
  }[] = [];

  constructor(
    private readonly repository: CertificateRepository = new NoopCertificateRepository(),
    private readonly clock: SimClock = realClock,
  ) {
    this.load();
  }

  /**
   * Calls `listener` after every change to the installed roots or stored
   * chains (#537: the 2.x `CertificateEntries` count). Pending CSRs do not
   * count. Returns the unsubscribe function.
   */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  private notifyChanged(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch (err) {
        console.error("Certificate store listener threw:", err);
      }
    }
  }

  // ── Ordering ────────────────────────────────────────────────────────────

  /**
   * Runs `op` once every certificate operation started before it has
   * completed. When none is pending, `op` runs at once and a synchronous
   * result is returned synchronously (a 2.x query then still answers in
   * the tick of its CALL). An operation that throws or rejects does not
   * block the ones after it. `op` must not call `runExclusive` itself.
   */
  runExclusive<T>(op: () => T): T | Promise<Awaited<T>> {
    if (this.#pendingOperations === 0) {
      const result = op();
      if (!isPromiseLike(result)) return result;
      return this.track(Promise.resolve(result));
    }
    return this.track(this.#tail.then(op) as Promise<Awaited<T>>);
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.#pendingOperations++;
    const done = (): void => {
      this.#pendingOperations--;
    };
    this.#tail = operation.then(done, done);
    return operation;
  }

  // ── CSR (A02 / A03) ─────────────────────────────────────────────────────

  async generateNewCsr(
    serial: string,
    cpoName: string,
    options?: CsrGenerationOptions,
    use: SignedCertificateUse = "ChargingStationCertificate",
  ): Promise<string> {
    const generated = await generateCsr(serial, cpoName, options);
    this.#pendingCsrs.set(use, {
      pem: generated.pem,
      publicKey: new Uint8Array(generated.csr.publicKey.rawData),
      privateKey: generated.privateKey,
    });
    return generated.pem;
  }

  /**
   * Records a CSR the station did not generate itself (one forwarded by
   * `sendSignCertificate(csr)`). Returns `false`, and keeps any previous
   * pending CSR, when `pem` is not a parseable PKCS#10 request.
   */
  recordPendingCsr(use: SignedCertificateUse, pem: string): boolean {
    try {
      const csr = new x509.Pkcs10CertificateRequest(pem);
      this.#pendingCsrs.set(use, {
        pem,
        publicKey: new Uint8Array(csr.publicKey.rawData),
      });
      return true;
    } catch {
      return false;
    }
  }

  pendingCsr(use: SignedCertificateUse): string | undefined {
    return this.#pendingCsrs.get(use)?.pem;
  }

  // ── Signed chains ───────────────────────────────────────────────────────

  /**
   * OCPP 1.6 CertificateSigned: stores the chain unconditionally, without
   * consulting or clearing the pending CSR (the 1.6 behaviour before #456).
   * It replaces the previous chain of the same use, so persisted rows do
   * not pile up; no 1.6 message reads signed chains back. The caller has
   * already parsed every PEM.
   */
  storeSignedChain(
    pemChain: readonly string[],
    use: SignedCertificateUse = "ChargingStationCertificate",
  ): Promise<StoredCertificateChain> {
    return this.runExclusive(async () => {
      const chain = await this.buildChain(use, pemChain);
      this.replaceChains(use, chain);
      return chain;
    });
  }

  /**
   * OCPP 2.x CertificateSigned: accepts the chain only when a CSR is pending
   * for `use`, the leaf carries that CSR's public key and the current date is
   * within its validity period: not before `notBefore` and not after
   * `notAfter` (2.0.1 and 2.1 A02.FR.06, #587; a chain that fails is not
   * valid for this station, A02.FR.07). On success
   * the chain replaces any older chain of the same use (A02.FR.09/10: the
   * newest certificate is the one used) and the CSR is no longer pending.
   * On failure nothing changes, the CSR stays pending.
   */
  applySignedChain(
    use: SignedCertificateUse,
    pemChain: readonly string[],
  ): Promise<ApplySignedChainOutcome> {
    return this.runExclusive(() => this.applySignedChainNow(use, pemChain));
  }

  private async applySignedChainNow(
    use: SignedCertificateUse,
    pemChain: readonly string[],
  ): Promise<ApplySignedChainOutcome> {
    if (pemChain.length === 0) return { status: "Malformed" };
    let chain: StoredCertificateChain;
    let leafKey: Uint8Array;
    try {
      chain = await this.buildChain(use, pemChain);
      leafKey = new Uint8Array(
        new x509.X509Certificate(chain.pems[0]).publicKey.rawData,
      );
    } catch {
      return { status: "Malformed" };
    }
    const pending = this.#pendingCsrs.get(use);
    if (!pending) return { status: "NoPendingCsr" };
    if (!bytesEqual(pending.publicKey, leafKey)) {
      return { status: "PublicKeyMismatch" };
    }
    // Checked after the key, so a chain answering a superseded CSR is told
    // apart from an invalid answer to this one (#587).
    const failure = await checkSignedChain({
      use,
      chain: chain.pems.map((pem) => new x509.X509Certificate(pem)),
      anchors: this.listRootCertificates([hierarchyRootUse(use)]).flatMap(
        (root) => {
          try {
            return [new x509.X509Certificate(root.pem)];
          } catch {
            // A root stored by an older build that the parser refuses now.
            return [];
          }
        },
      ),
      now: this.clock.now(),
    });
    if (failure) return failure;

    // Bound before the change is announced, so a listener reading
    // tlsClientIdentity() sees the new chain with its key. The leaf is
    // new (its CSR's key pair is), so no chain replaced below shares it.
    if (pending.privateKey) {
      this.#chainKeys.set(chain.pems[0], pending.privateKey);
    }
    this.replaceChains(use, chain);
    this.#pendingCsrs.delete(use);
    return { status: "Accepted", chain };
  }

  /**
   * The current Charging Station certificate chain with its private key
   * (#537, A02.FR.08), or `undefined` when there is no such chain or the
   * store does not hold its key: a chain signed for a CSR the caller
   * supplied, one stored by 1.6 CertificateSigned, or any chain read back
   * after a restart. The key is exported for the TLS handshake only; the
   * caller must not log or persist it. A chain replaced while its key is
   * exported is not returned: the answer is the chain current once the
   * export completes.
   */
  async tlsClientIdentity(): Promise<TlsClientIdentity | undefined> {
    for (;;) {
      const { chain, privateKey } = this.currentClientChain();
      if (!chain || !privateKey) return undefined;
      const pkcs8 = await crypto.subtle.exportKey("pkcs8", privateKey);
      const [current] = this.listSignedChains("ChargingStationCertificate");
      if (current?.pems[0] !== chain.pems[0]) continue;
      if (this.#chainKeys.get(chain.pems[0]) !== privateKey) continue;
      return {
        cert: current.pems.map((pem) => `${pem}\n`).join(""),
        key: `${x509.PemConverter.encode(pkcs8, "PRIVATE KEY")}\n`,
        notBefore: new x509.X509Certificate(chain.pems[0]).notBefore,
      };
    }
  }

  /**
   * The validity period of the certificate the station uses for `use`: the
   * leaf of the newest stored chain, as measured by the start of its
   * validity (A02.FR.15), among those whose validity has begun; when none
   * has begun yet, the newest. Public material only. Absent when no chain of
   * that use is stored, or when its leaf does not parse (#1157, A03.FR.02).
   */
  currentLeafValidity(
    use: SignedCertificateUse,
  ): { leaf: string; notBefore: Date; notAfter: Date } | undefined {
    const now = this.clock.now();
    const parsed = this.listSignedChains(use).flatMap((chain) => {
      try {
        const cert = new x509.X509Certificate(chain.pems[0]);
        return [
          {
            leaf: chain.pems[0],
            notBefore: cert.notBefore,
            notAfter: cert.notAfter,
          },
        ];
      } catch {
        return [];
      }
    });
    const started = parsed.filter((c) => c.notBefore.getTime() <= now);
    const pool = started.length > 0 ? started : parsed;
    return pool.sort(
      (a, b) => b.notBefore.getTime() - a.notBefore.getTime(),
    )[0];
  }

  /** Whether {@link tlsClientIdentity} has an identity to export, without
   *  exporting the key. */
  hasTlsClientIdentity(): boolean {
    return this.currentClientChain().privateKey !== undefined;
  }

  /** The current Charging Station certificate chain and the key bound to
   *  its leaf, if the store holds one. */
  private currentClientChain(): {
    chain?: StoredCertificateChain;
    privateKey?: CryptoKey;
  } {
    const [chain] = this.listSignedChains("ChargingStationCertificate");
    return { chain, privateKey: chain && this.#chainKeys.get(chain.pems[0]) };
  }

  /**
   * Drops every private key the store holds in memory (#537): those of
   * accepted chains and of pending CSRs. Chains, roots and CSRs stay, as
   * after a restart. Called when the charge point owning the store is
   * replaced (`cp.update`), so a discarded instance keeps no key.
   */
  forgetPrivateKeys(): void {
    this.#chainKeys.clear();
    for (const [use, pending] of this.#pendingCsrs) {
      if (pending.privateKey) {
        this.#pendingCsrs.set(use, {
          pem: pending.pem,
          publicKey: pending.publicKey,
        });
      }
    }
  }

  // ── OCSP (2.x M06, #537) ────────────────────────────────────────────────

  /**
   * GetCertificateStatus `ocspRequestData` for every member of the stored
   * `use` chain, leaf first, whose certificate names an OCSP responder
   * (M06.FR.07: the certificate and its sub-CAs). A member without one is
   * left out: OCPP requires a responderURL.
   */
  ocspRequestData(use: SignedCertificateUse): OcspRequestData[] {
    return this.listSignedChains(use).flatMap((chain) =>
      chain.pems.flatMap((pem, i): OcspRequestData[] => {
        const responderURL = ocspResponderUrl(pem);
        return responderURL ? [{ ...chain.hashData[i], responderURL }] : [];
      }),
    );
  }

  /** Caches the OCSP response a CSMS returned for `hash` (M06.FR.06),
   *  replacing an older one. Memory-only; dropped with the last chain
   *  holding the certificate. */
  cacheOcspResponse(hash: CertificateHashDataLike, ocspResult: string): void {
    this.#ocspResponses = [
      ...this.#ocspResponses.filter(
        (entry) => !certificateHashDataEquals(entry.hash, hash),
      ),
      { hash: { ...hash }, ocspResult, cachedAt: this.nowIso() },
    ];
  }

  cachedOcspResponse(
    hash: CertificateHashDataLike,
  ): CachedOcspResponse | undefined {
    const entry = this.#ocspResponses.find((e) =>
      certificateHashDataEquals(e.hash, hash),
    );
    return entry && { ocspResult: entry.ocspResult, cachedAt: entry.cachedAt };
  }

  listSignedChains(use?: SignedCertificateUse): StoredCertificateChain[] {
    return this.#entries.flatMap((e) =>
      e.kind === "chain" && (use === undefined || e.value.use === use)
        ? [e.value]
        : [],
    );
  }

  // ── Trust anchors (M05 / M03 / M04) ─────────────────────────────────────

  /**
   * Installs a root after parsing and hashing it. `StoreFull` when the
   * store already holds `maxEntries` roots (signed chains do not count).
   * Installs run one at a time ({@link runExclusive}), so concurrent ones
   * cannot overshoot the limit. Duplicates are kept, as before #456, unless
   * `replaceDuplicate` is set. `PersistFailed` when the database refuses
   * the row: the store then keeps its previous content, so a certificate
   * answered as installed is one that survives a restart.
   */
  installRootCertificate(
    use: RootCertificateUse,
    pem: string,
    options: InstallRootCertificateOptions,
  ): Promise<InstallRootCertificateOutcome> {
    return this.runExclusive(() =>
      this.installRootCertificateNow(use, pem, options),
    );
  }

  private async installRootCertificateNow(
    use: RootCertificateUse,
    pem: string,
    { maxEntries, replaceDuplicate = false }: InstallRootCertificateOptions,
  ): Promise<InstallRootCertificateOutcome> {
    const trimmed = pem.trim();
    let hashData: CertificateHashData;
    try {
      hashData = await computeCertificateHashData(trimmed);
    } catch {
      return { status: "Malformed" };
    }
    const duplicate = replaceDuplicate
      ? this.#entries.find(
          (e) =>
            e.kind === "root" &&
            certificateHashDataEquals(e.value.hashData, hashData),
        )
      : undefined;
    const kept = this.listRootCertificates().length - (duplicate ? 1 : 0);
    if (kept >= maxEntries) {
      return { status: "StoreFull", limit: maxEntries };
    }
    const certificate: InstalledRootCertificate = {
      use,
      pem: trimmed,
      hashData,
      installedAt: this.nowIso(),
    };
    const entry: Entry = {
      kind: "root",
      seq: this.#nextSeq++,
      value: certificate,
    };
    if (!this.persist(entry)) return { status: "PersistFailed" };
    this.#entries.push(entry);
    if (duplicate) this.remove(duplicate);
    this.notifyChanged();
    return { status: "Installed", certificate };
  }

  /** Installed roots in install order, optionally limited to `uses`. */
  listRootCertificates(
    uses?: readonly RootCertificateUse[],
  ): InstalledRootCertificate[] {
    return this.#entries.flatMap((e) =>
      e.kind === "root" && (uses === undefined || uses.includes(e.value.use))
        ? [e.value]
        : [],
    );
  }

  /**
   * GetInstalledCertificateIds, version-neutral. `queries` absent means
   * every installed certificate (2.x omits `certificateType` for "all").
   * `V2GCertificateChain` lists each stored chain of a `v2gChainUses` use
   * as its leaf with the sub-CAs as children (M03.FR.05). The default is
   * 2.0.1's single V2G certificate; 2.1 adds `V2G20Certificate` (#537).
   */
  installedCertificateIds(
    queries?: readonly InstalledCertificateQuery[],
    v2gChainUses: readonly SignedCertificateUse[] = ["V2GCertificate"],
  ): InstalledCertificateIds[] {
    const wants = (q: InstalledCertificateQuery) =>
      queries === undefined || queries.includes(q);
    return this.#entries.flatMap((e): InstalledCertificateIds[] => {
      if (e.kind === "root") {
        return wants(e.value.use)
          ? [
              {
                use: e.value.use,
                hashData: e.value.hashData,
                childHashData: [],
              },
            ]
          : [];
      }
      if (
        !v2gChainUses.includes(e.value.use) ||
        !wants("V2GCertificateChain")
      ) {
        return [];
      }
      const [leaf, ...children] = e.value.hashData;
      return [
        { use: "V2GCertificateChain", hashData: leaf, childHashData: children },
      ];
    });
  }

  /** The first installed root matching `hash`, the one a delete removes. */
  findRootCertificate(
    hash: CertificateHashDataLike,
  ): InstalledRootCertificate | undefined {
    return this.listRootCertificates().find((root) =>
      certificateHashDataEquals(root.hashData, hash),
    );
  }

  /**
   * Trust-store delete (the OCPP 1.6 DeleteCertificate scope): removes the
   * first installed root matching `hash`. Signed chains are not searched.
   */
  deleteRootCertificate(
    hash: CertificateHashDataLike,
  ): InstalledRootCertificate | undefined {
    const entry = this.#entries.find(
      (e) =>
        e.kind === "root" && certificateHashDataEquals(e.value.hashData, hash),
    );
    if (!entry || entry.kind !== "root") return undefined;
    this.remove(entry);
    this.notifyChanged();
    return entry.value;
  }

  /**
   * DeleteCertificate over everything the station holds (2.x, M04): the
   * first matching root, else a stored chain one of whose members matches.
   * A ChargingStationCertificate chain is refused (M04.FR.06); any other
   * chain is removed whole, sub-CAs included (M04.FR.08 allows it).
   */
  deleteCertificate(hash: CertificateHashDataLike): DeleteCertificateOutcome {
    const root = this.deleteRootCertificate(hash);
    if (root) return { status: "Deleted", use: root.use };
    const entry = this.#entries.find(
      (e) =>
        e.kind === "chain" &&
        e.value.hashData.some((h) => certificateHashDataEquals(h, hash)),
    );
    if (!entry) return { status: "NotFound" };
    if (entry.value.use === "ChargingStationCertificate") {
      return { status: "ChargingStationCertificate" };
    }
    this.remove(entry);
    this.notifyChanged();
    return { status: "Deleted", use: entry.value.use };
  }

  clearAll(): void {
    this.#pendingCsrs.clear();
    this.#chainKeys.clear();
    this.#ocspResponses = [];
    this.#entries = [];
    this.runSafely("clear certificates", () => this.repository.clear());
    this.notifyChanged();
  }

  toJSON(): CertificateStoreJson {
    return {
      pendingCsrs: [...this.#pendingCsrs].map(([use, csr]) => ({
        use,
        pem: csr.pem,
      })),
      rootCerts: this.listRootCertificates(),
      signedChains: this.listSignedChains().map((chain) => [...chain.pems]),
    };
  }

  toString(): string {
    return JSON.stringify(this.toJSON());
  }

  // ── internals ───────────────────────────────────────────────────────────

  /**
   * Hashes each chain member against its issuer: the next member when its
   * subject is the issuer, else an installed root with that subject, else
   * the member itself (self-signed, or an issuer the station does not hold;
   * issuerKeyHash is then an approximation).
   */
  private async buildChain(
    use: SignedCertificateUse,
    pemChain: readonly string[],
  ): Promise<StoredCertificateChain> {
    const pems = pemChain.map((pem) => pem.trim());
    const certs = pems.map((pem) => new x509.X509Certificate(pem));
    const hashData = await Promise.all(
      certs.map((cert, i) => {
        const next = certs[i + 1];
        const issuerPem =
          next && next.subject === cert.issuer
            ? pems[i + 1]
            : this.listRootCertificates().find(
                (root) => subjectOf(root.pem) === cert.issuer,
              )?.pem;
        return computeCertificateHashData(pems[i], issuerPem);
      }),
    );
    return { use, pems, hashData, storedAt: this.nowIso() };
  }

  private nowIso(): string {
    return new Date(this.clock.now()).toISOString();
  }

  /**
   * Stores `chain` in place of every chain of the same use. A chain the
   * database refuses is still kept in memory (logged): CertificateSigned
   * has no status for a station-side failure.
   */
  private replaceChains(
    use: SignedCertificateUse,
    chain: StoredCertificateChain,
  ): void {
    for (const entry of this.#entries.filter(
      (e) => e.kind === "chain" && e.value.use === use,
    )) {
      this.remove(entry, { pruneOcsp: false });
    }
    const entry: Entry = { kind: "chain", seq: this.#nextSeq++, value: chain };
    this.persist(entry);
    this.#entries.push(entry);
    // After the push: a sub-CA the new chain shares keeps its response.
    this.pruneOcspResponses();
    this.notifyChanged();
  }

  /** Stores `entry`; `false` (logged) when the repository refuses it. */
  private persist(entry: Entry): boolean {
    const [body, installedAt] =
      entry.kind === "root"
        ? [
            { pem: entry.value.pem, hashData: entry.value.hashData },
            entry.value.installedAt,
          ]
        : [
            { pems: entry.value.pems, hashData: entry.value.hashData },
            entry.value.storedAt,
          ];
    return this.runSafely("persist certificate", () =>
      this.repository.insert({
        seq: entry.seq,
        kind: entry.kind,
        use: entry.value.use,
        body: JSON.stringify(body),
        installedAt,
      }),
    );
  }

  /** Drops cached OCSP responses no stored chain member matches any more. */
  private pruneOcspResponses(): void {
    const stored = this.listSignedChains().flatMap((chain) => chain.hashData);
    this.#ocspResponses = this.#ocspResponses.filter((cached) =>
      stored.some((h) => certificateHashDataEquals(h, cached.hash)),
    );
  }

  private remove(entry: Entry, { pruneOcsp = true } = {}): void {
    this.#entries = this.#entries.filter((e) => e !== entry);
    if (entry.kind === "chain") {
      this.#chainKeys.delete(entry.value.pems[0]);
      if (pruneOcsp) this.pruneOcspResponses();
    }
    this.runSafely("delete certificate", () =>
      this.repository.delete(entry.seq),
    );
  }

  private load(): void {
    let rows: StoredCertificate[];
    try {
      rows = this.repository.loadAll();
    } catch (err) {
      console.error("Failed to load installed certificates:", err);
      return;
    }
    for (const row of rows) {
      this.#nextSeq = Math.max(this.#nextSeq, row.seq + 1);
      const entry = rowToEntry(row);
      if (entry) this.#entries.push(entry);
      else console.error(`Skipping unreadable certificate row seq=${row.seq}`);
    }
  }

  /** Runs a repository write; `false` (logged) when it throws. */
  private runSafely(what: string, fn: () => void): boolean {
    try {
      fn();
      return true;
    } catch (err) {
      console.error(`Failed to ${what}:`, err);
      return false;
    }
  }
}
