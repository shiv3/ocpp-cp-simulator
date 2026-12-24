---
title: Per-charge-point TLS trust stores (spike)
type: analysis
summary: Spike for #1142 — each charge point in one daemon already opens its own TLS connection with its own trust anchors and client certificate; measured isolation on Bun 1.4.3 and Node 22 (plus `ws`), the limits (Bun ignores `serverName`, no per-socket session reuse, CA-count cost), the recommended design for #1143-#1151 and refined child scopes.
sources:
  - packages/core/src/cp/infrastructure/transport/wsUrlWithBasic.ts
  - packages/core/src/cp/infrastructure/transport/ws/socketWrappers.ts
  - packages/core/src/cp/infrastructure/transport/ws/connectionOpener.ts
  - packages/core/src/cp/infrastructure/transport/ws/connectionProbe.ts
  - packages/core/src/cp/domain/transport/ConnectionSecurity.ts
  - apps/cli/src/server/registry/tlsPaths.ts
  - apps/cli/src/server/registry/persistence.ts
  - apps/cli/src/server/rpc/cpProbe.ts
  - "issue #1142"
related:
  - ../concepts/security-profiles.md
  - ../concepts/ocpp-versions-and-transports.md
  - ../entities/daemon.md
  - ../concepts/control-plane.md
updated: 2026-12-24
---

# Per-charge-point TLS trust stores (spike)

Question of #1142: two simulated chargers use the same `wss://` CSMS URL
but trust different roots (one device ships root A, another root B, some can
store only one). Can one daemon reproduce that, without touching process-wide
trust and without disabling hostname checks?

**Answer: yes, and the transport already does it.** Trust anchors, client
certificate and key travel **per socket** from the charge point to the
runtime's TLS stack. What is missing is a way to manage and reference them
(registry, per-CP modes, UI), not the transport. All numbers below were
measured with local `openssl` PKIs on **Bun 1.4.3** (the pinned runtime) and
**Node 22.23 with `ws` 8**; no external network.

## What exists today (audit)

| Piece                       | Where                                                                                                 | Per CP?                                                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| TLS options type            | `OcppTlsOptions { ca, cert, key, rejectUnauthorized, serverName }` (`ConnectionSecurity.ts`)          | One value per charge point (`OCPPWebSocket._tls`), read again on **every** connect attempt (`connectionOpener.ts`)           |
| Bun socket                  | `new WebSocket(url, { protocols, headers, tls })` in `openOcppWebSocket`                              | Native per-socket `tls`, no global state                                                                                     |
| Node socket                 | `DeferredNodeWebSocket` passes `ca/cert/key/rejectUnauthorized/servername` to `ws`                    | Per socket (`https.request` options)                                                                                         |
| Browser                     | plain `WebSocket`, no TLS options                                                                     | Not possible: the browser's own trust store always applies (Local mode)                                                      |
| CLI flag                    | `--tls-ca <path>` reads a PEM bundle once (`parseArgs.ts`)                                            | One CP per process, so global in effect                                                                                      |
| Daemon create/update        | `tlsCaPath`, `tlsCertPath`, `tlsKeyPath` in the `cp.*` contract, stored in `charge_points.tls_*_path` | Yes: PEM is **read from a daemon-side path** at create and restore (`readTlsFromPaths`); the path, not the PEM, is persisted |
| Refusal probe               | `probeUpgradeRefusal` calls `fetch(..., { tls })`                                                     | Honoured by Bun's `fetch`; **ignored by Node's `fetch`** (see limits)                                                        |
| Connection probe (#1132)    | `cp.probe` opens one real socket through `openOcppWebSocket` with the supplied `tls`                  | Yes, same path as a real connect                                                                                             |
| OCPP-installed certificates | `CertificateStore` (#456/#537), renewed client certificate (`clientCertificateState.ts`)              | Separate: protocol-installed material, not the configured bootstrap roots                                                    |

So a daemon with two charge points created with different `tlsCaPath` values
already has independent trust anchors. A reconnect after `cp.update` rebuilds
the options, so a changed bundle takes effect on the next attempt.

## Measured results

Fixtures: PKI A, PKI B and an unrelated root U (RSA-2048, 30-day, CA:TRUE);
leaf certificates for `localhost`/`127.0.0.1`; Node `https` + `ws` servers
presenting a chain anchored in A (port 1), in B (port 2), a leaf for another
name (port 3), a server requiring a client certificate from A (port 4), and
one recording the SNI it receives (port 5). Each cell is one connection.

### Trust anchors (both runtimes identical)

| `ca` given to the socket | server chain A | server chain B |
| ------------------------ | -------------- | -------------- |
| none (runtime default)   | fails          | fails          |
| A                        | **opens**      | fails          |
| B                        | fails          | **opens**      |
| A + B (one bundle)       | **opens**      | **opens**      |
| U (unrelated)            | fails          | fails          |

- **Custom-only, no fallback.** A `ca` option **replaces** the default roots;
  a connection configured with B never succeeds against a chain anchored only
  in A, whatever else the process trusts. This holds even when the process
  environment widens the default trust: with `NODE_EXTRA_CA_CERTS=A` (both
  runtimes) or `SSL_CERT_FILE=A` (Bun only; Node ignores it), a socket with no
  `ca` opens against A, while a socket with `ca=B` still fails. So "default"
  mode inherits the environment; "custom-only" does not.
- **Hostname verification stays on.** A chain anchored in A but issued for
  another name fails with `ca=A` (both runtimes). `rejectUnauthorized` was
  never changed in any probe.
- **Reconnect after a config change.** The sequence A→srv1 (opens), B→srv1
  (fails), B→srv2 (opens), A→srv2 (fails), A+B→srv2 (opens) behaves as the
  table says in both runtimes: nothing is remembered from a previous
  attempt with another bundle.

### Isolation under concurrency

10 rounds x 60 simultaneous connections, each with a pseudo-randomly chosen
bundle (none, A, B, A+B, U) against server A or B, started in one tick:
**600 connections, 0 outcomes different from the table**, on both runtimes
(slowest handshake ~160 ms). Warm-then-flip sequences (open with A, then B
and "none" against the same host and port, repeated three times) never
succeed after a success with another bundle, so the runtime's context or
session caches do not leak trust between bundles.

### Client certificates (security profile 3)

40 simultaneous connections to a server that requires a client certificate
issued by A, four identities (client certificate from A x2, one from B, none):
**0 wrong outcomes** on both runtimes, and the server saw exactly the A
identities on exactly the connections that carried them (10 + 10 per runtime). Per-socket `cert`/`key` is isolated the same
way as `ca`.

### SNI and server name

| Probe (server records SNI)                    | Node 22 + `ws`                    | Bun 1.4.3                                                         |
| --------------------------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| URL host `localhost`                          | SNI `localhost`                   | SNI `localhost`                                                   |
| URL host `127.0.0.1`                          | no SNI (an IP is never sent)      | no SNI                                                            |
| `serverName: "a.test"` (cert has `a.test`)    | SNI `a.test`, verified against it | **ignored**: SNI stays `localhost`, verified against the URL host |
| `serverName: "other.example"` (cert lacks it) | fails                             | **opens** (name check uses the URL host)                          |

`OcppTlsOptions.serverName` is therefore honoured on Node and **silently
ignored by Bun's WebSocket client** (1.4.3). Today's tests pass
`serverName: "localhost"` against a `localhost` URL, which cannot tell the
difference. Consequence: on Bun a charger cannot present an SNI different
from the URL's host; the URL host is what is verified. A test or UI that
needs SNI override has to say so (capability flag, #1151).

### Session reuse

Across 15 sequential connections (3 rounds of five bundle changes) the server
saw **0 resumed sessions** on both runtimes: each socket does a full
handshake, so there is no resumption state that could carry trust from one
charge point to another. (Cost: a full handshake per connection; not a
problem at the measured scale.)

### Number of CAs and cost

One bundle holding N roots (A first or last), connection to a server chained
to A; the second connection with the identical string is the warm case.

| Roots in the bundle | PEM size | Bun first / warm | Node first / warm |
| ------------------- | -------- | ---------------- | ----------------- |
| 1                   | 1 KB     | 3-4 / 4 ms       | 7-8 / 5-7 ms      |
| 10                  | 6 KB     | 4 / 2-3 ms       | 6-9 / 8-10 ms     |
| 100                 | 58 KB    | 5 / 3-4 ms       | 11-13 / 10-12 ms  |
| 500                 | 290 KB   | 8 / 4 ms         | 20-24 / 21-25 ms  |
| 1000                | 580 KB   | 10-12 / 4-5 ms   | 46-51 / 37-42 ms  |

- A bundle of 1000 roots works on both; with A removed it fails (no silent
  truncation). Position of A in the bundle does not matter.
- 200 charge points, each with a distinct 50-root bundle, connecting at once:
  **0 wrong outcomes**; Bun 440 ms and +14 MB RSS, Node 1.0 s and +72 MB. The
  same 200 with only two distinct bundle strings: +4 MB (Bun) / +23 MB (Node),
  so the runtimes cache per distinct string; a shared registry should hand
  out the **same string** to charge points that select the same roots.
- Practical cap: the MVP (a handful of roots per CP) is far inside the
  measured range; a registry limit of 64 roots per CP and 1 MB per upload is
  generous.

## Limits and risks found

1. **Bun ignores `serverName`** (above). Not a security issue (verification
   uses the URL host), but the option is documented as honoured. Profile 2
   configurations that rely on an SNI override cannot be reproduced on Bun.
2. **Node `fetch` ignores `tls`** (re-measured: every private-CA request failed on Node whatever `tls` held; Bun applied it per request). `probeUpgradeRefusal` (the post-handshake
   "why was the upgrade refused" request, #288) passes `{ tls }` to `fetch`;
   Bun applies it, Node's undici does not, so under the Node CLI that probe
   verifies against default roots and can fail to explain a refusal for a
   private-CA charger. The handshake itself is unaffected (it uses `ws`). Fix
   is small (use `https.request` with the same options on Node) and belongs
   with #1144.
3. **Only paths are persisted.** `tlsCaPath` is read when the charge point is
   created or restored; a file changed later is not seen until restart or
   update, and a path is a daemon-side filesystem concept that a web console
   cannot upload to. A registry by fingerprint removes both problems.
4. **The default is the runtime's bundled set**, not the OS store
   ([Security profiles](../concepts/security-profiles.md)), plus whatever
   `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` add. "Default" mode must be
   documented as exactly that.
5. **Browser Local mode cannot do any of this** (no TLS options on the DOM
   `WebSocket`). Controls must be disabled there.
6. Only 1.4.3 was measured; the repo's `@types/bun` is 1.4.4 and 1.4.4 changes
   how failed handshakes report their cause (#1034). The isolation probes
   check outcomes (open or not), not error text, but they should be re-run on
   1.4.4 when the pin moves.

## Decisions (recommended)

- **Two modes, no additive mode in the MVP.** `default` (nothing configured,
  today's behaviour) and `custom-only` (the selected roots replace the
  defaults, measured to have no fallback). An additive "defaults plus these"
  mode is technically possible (`tls.rootCertificates` exists on both: 121
  roots on Bun 1.4.3, 116 on Node 22, so a bundle can be built as defaults
  plus the selected roots), but it changes what "trusted" means per runtime
  version; evaluate separately, as the issue asks.
- **Registry by SHA-256 DER fingerprint** (#1143): public CA certificates
  only, normalised to PEM, deduplicated, referenced by charge points. A CP
  stores fingerprints; the transport builds one PEM string per distinct set
  and shares it (memory, above).
- **Per-CP config** (#1144): `tlsTrust: { mode: "default" | "custom-only",
rootFingerprints?: string[] }`, optional everywhere; the existing
  `tlsCaPath` keeps working and, when both are given, the registry roots win
  and the path is rejected (no silent merge). Empty `custom-only` and unknown
  fingerprints are rejected at create/update.
- **Reconnect rule**: an update that changes trust drops the current socket
  and reconnects immediately (the options are re-read per attempt; verified).
- **Never** set process-global trust, `NODE_TLS_REJECT_UNAUTHORIZED` or
  `rejectUnauthorized: false` from this feature.

## Compatibility matrix

| Capability                           | Bun 1.4.3 (daemon)             | Node 22 + `ws`                  | Browser Local |
| ------------------------------------ | ------------------------------ | ------------------------------- | ------------- |
| Per-CP trust anchors, custom-only    | yes                            | yes                             | no            |
| Several roots in one CP              | yes (1000 tested)              | yes                             | no            |
| Per-CP client certificate and key    | yes                            | yes                             | no            |
| Isolation under 60-way concurrency   | yes                            | yes                             | n/a           |
| No fallback to process or env trust  | yes                            | yes                             | n/a           |
| SNI / `serverName` override          | **no** (ignored)               | yes                             | no            |
| Refusal probe honours the CP's trust | yes                            | **no**                          | n/a           |
| OCPP security profiles 2 and 3       | yes                            | yes                             | no            |
| SOAP charge points (1.5/1.6S)        | possible, not built: see below | no (Node `fetch` ignores `tls`) | n/a           |

### SOAP charge points (considered separately, as the issue asks)

The SOAP versions do not use a WebSocket: `OCPPSoapHandler` posts each call
with a plain `fetch(centralSystemUrl, ...)` and passes no `tls` option, so a
SOAP charge point always verifies against the runtime's default roots, and
`--tls-ca` does not reach it. Bun's `fetch` accepts a per-request `tls`
option and applied it per request in a probe (A trusted by one request, B by
the next, against the same two servers: the outcomes followed the option each
time; 120 concurrent requests with mixed bundles: 0 wrong). Node's `fetch`
(undici) ignored `tls` entirely: every private-CA request failed whatever was
passed. So per-charge-point trust for SOAP is feasible on the daemon runtime
(Bun) by passing the resolved `ca` to that one `fetch`, and not on Node
without moving the SOAP client to `https.request`. It is a self-contained
follow-up (the inbound SOAP endpoint is plain HTTP on the daemon and is not
affected); it is not part of #1143-#1151.

## Refined child scopes

- **#1143 Registry.** Daemon-side store (state DB table: fingerprint,
  PEM, subject, issuer, validity, `isCa`, created-at, owner per #979);
  import PEM/DER with 64 KB per file / 1 MB per request / 64 roots per
  request; reject anything containing a private key, anything that is not a
  CA certificate (basicConstraints), malformed input; dedupe by fingerprint;
  delete refused while referenced. Separate from the OCPP `CertificateStore`.
  Control-plane methods `tlsRoots.import|list|delete`.
- **#1144 Per-CP trust.** `tlsTrust` field on `cp.create` / `cp.update` /
  snapshot / persistence (new nullable column or JSON, additive migration);
  resolver turning fingerprints into the PEM string handed to the existing
  `tls.ca`; validation; reconnect on change; Node refusal-probe fix; CLI
  `--tls-ca` unchanged. Requires #1143.
- **#1146 Isolation tests.** The measurements above as deterministic tests
  (two local PKIs, TLS fixtures from `@peculiar/x509`), through the daemon
  path, with restart.
- **#1145 UI.** Registry page and per-CP selector; disabled with an
  explanation in Local mode; i18n in en/ja/zh-CN/fr.
- **#1147 Diagnostics.** Reuse `cp.probe` with the CP's resolved trust and
  show the failing stage (untrusted root, hostname, client certificate).
- **#1148 Capacity.** Enforce the limits above and surface them.
- **#1149 Blueprints.** Reference roots by fingerprint, not path.
- **#1150 OCPP runtime trust bridge.** `InstallCertificate` of a CSMS root
  affecting the next connection; coordinate #563.
- **#1151 TLS capabilities and SNI.** Expose per-runtime capabilities
  (SNI override is Node-only today); coordinate #1057.

## How the numbers were produced

Throwaway scripts (not committed): `openssl` generated three roots, leaf
certificates and 1000 filler roots; five local Node `https`/`ws` servers; one
client script ran unchanged under `bun` and `node`, opening sockets the way
`openOcppWebSocket` does (Bun `new WebSocket(url, { tls })`, Node
`new ws.WebSocket(url, { ca, cert, key, servername })`). The repository's own
transport was additionally exercised: the same 10 x 60 mixed-bundle run
through `openOcppWebSocket` with security profile 2 on Bun 1.4.3 gave 600
connections and 0 unexpected outcomes. The Node `ws` path of the repository
(`DeferredNodeWebSocket`) forwards the same options to `ws` unchanged (see
`socketWrappers.ts`), which the Node column of the tables measures directly.
