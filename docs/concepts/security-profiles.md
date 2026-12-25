---
title: OCPP 1.6 security profiles
type: concept
summary: CLI / server-mode support for the OCPP 1.6 Security Whitepaper transport profiles 1–3 (Basic Auth with AuthorizationKey, server-cert verification, mutual TLS), the related flags, configuration keys and security messages.
sources:
  - README.md (Security Profiles section, PR #97 / issue #94)
  - apps/cli/src/
  - packages/core/src/cp/domain/security/CertificateStore.ts (certificate store, issue #456)
  - packages/core/src/cp/infrastructure/persistence/SqliteCertificateRepository.ts (`certificates` table, issue #878)
  - packages/core/src/cp/infrastructure/transport/certificateUseMapping.ts (certificate-use mapping, issue #456)
  - packages/core/src/cp/infrastructure/transport/v201/certificatesV201.ts (2.x certificate handlers, issue #456)
  - packages/core/src/cp/domain/security/SignCertificateBackoff.ts (A02.FR.17-19 resend back-off, issue #537)
  - packages/core/src/cp/domain/security/networkProfiles.ts (2.x SetNetworkProfile checks and slots, B09)
  - packages/core/src/cp/domain/security/networkProfileFailover.ts (2.x network profile failover, B10, issue #1155)
  - packages/core/src/cp/infrastructure/transport/v201/certificateSigningV201.ts (2.x SignCertificate, GetCertificateStatus, issue #537)
  - packages/core/src/cp/infrastructure/transport/v201/certificateSigningV201.ts (`checkRenewal`, A03.FR.02, issue #1157)
  - packages/core/src/cp/infrastructure/transport/v201/eventQueuesV201.ts (2.x SecurityEventNotification, issues #537, #552)
  - packages/core/src/cp/infrastructure/transport/handlers/call/CertificateManagementHandlers.ts (1.6 DeleteCertificate M04.FR.06, issue #537)
  - packages/core/src/cp/domain/security/get15118EVCertificate.ts (Get15118EVCertificate relay, issue #537)
  - packages/core/src/cp/infrastructure/transport/OCPPWebSocket.ts (renewed client certificate, A02.FR.08 / A02.FR.28, issue #537)
  - packages/core/src/cp/infrastructure/transport/ws/clientCertificateState.ts (renewed client certificate state, A02.FR.08 / A02.FR.28)
  - packages/core/src/cp/infrastructure/transport/wsUrlWithBasic.ts (scheme rule, issue #277; TLS options, issue #289)
  - https://gist.github.com/juherr/2c5ca12a562a07f7a0da7ccbbb46b160 (profile 2 behind a TLS-terminating edge, measured on 0.7.8; issue #289)
related:
  - ../analyses/per-charge-point-tls-trust.md
  - ../entities/cli.md
  - ../entities/csms-peers.md
  - access-control.md
  - scenario-format.md
  - state-persistence.md
updated: 2026-12-24
---

# OCPP 1.6 security profiles

CLI/server mode supports the OCPP 1.6 Security Whitepaper transport profiles:

| Profile | Transport                            | Authentication / certificates                                                     |
| ------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| `1`     | as configured (`ws://` or `wss://`)  | HTTP Basic Auth with CP ID as the username and `AuthorizationKey` as the password |
| `2`     | `wss://` (a `ws://` URL is upgraded) | Profile 1 plus CSMS server certificate verification (`--tls-ca` for private CAs)  |
| `3`     | `wss://` (a `ws://` URL is upgraded) | Mutual TLS with `--tls-cert` + `--tls-key`; Basic Auth is disabled                |

Profiles 2/3 and TLS certificate files are available in CLI/server mode only,
not browser local mode.

## Transport scheme rule

A security profile only ever **upgrades** the transport; it never downgrades
it (#277):

- Profiles 2 and 3 mandate TLS (Security Whitepaper A00.FR.301+). A `ws://`
  URL is connected as `wss://` and a warning is logged naming the rewrite.
- Profile 1 (A00.FR.201–207) says nothing about the transport, and
  A00.FR.206 recommends carrying Basic Auth over a channel secured by other
  means. The configured scheme is therefore authoritative: `wss://` stays
  `wss://`. This is the normal case for a CSMS behind a TLS-terminating
  reverse proxy that can only negotiate Profile 1 with the station.
- Profile 0 leaves the URL untouched.
- Profile 1 over `ws://` logs a one-line warning that the `AuthorizationKey`
  is being sent in cleartext.

The web console mirrors the same rule in the config form: selecting Profile
2/3 flips a `ws://` URL to `wss://`; selecting Profile 1 or 0 leaves the
typed scheme alone.

Before #277 (releases up to 0.7.6) Profile 1 silently rewrote `wss://` to
`ws://`, so a CSMS behind Cloudflare / Traefik / an ALB received the
credentials in cleartext on port 80 and answered with a redirect that
surfaced as `Expected 101 status code`. The rule came from #178 §1.2 and was
withdrawn by its author in #277.

> **Profile 1 over `ws://` is cleartext.** The Basic Auth header — and with
> it the `AuthorizationKey` — is visible to, and replayable by, anyone on the
> path. Use `ws://` only on a trusted local network (e.g. a SteVe on the
> same host, as in the example below); for anything reachable from an
> untrusted network use `wss://`, with Profile 1 behind a TLS-terminating
> proxy, or Profiles 2/3 for end-to-end TLS.

## Flags

- `--security-profile <0|1|2|3>` selects transport security enforcement; `0` leaves transport/auth as configured, `1` adds Basic Auth without touching the scheme, `2`/`3` force `wss://` (see [Transport scheme rule](#transport-scheme-rule)).
- `--authorization-key <hex>` sets the `AuthorizationKey` used as the Basic Auth password for profiles 1 and 2.
- `--tls-ca <path>` loads a PEM CA bundle used to verify the CSMS server certificate. **Optional, and only for a private CA** — see below.
- `--tls-cert <path>` loads the PEM client certificate for profile 3 mutual TLS. On 2.x a Charging Station certificate the CSMS renews replaces it until the next restart or `cp.update` ([Renewed client certificate](#renewed-client-certificate)).
- `--tls-key <path>` loads the PEM client private key for profile 3 mutual TLS; the file must be mode `0600`.
- `--cpo-name <name>` sets the CPO name used when generating certificate signing requests.
- `--insecure-tls-key-perms` allows a `--tls-key` file readable by group/other for local testing.

These are distinct from the daemon-side `--web-console-basic-auth-*` gate
([Access control](access-control.md)), which protects the control plane, not
the CP → CSMS link.

### `--tls-ca` is optional, and it replaces rather than adds

The flag sits under the profile 2/3 examples and reads as required. It is
not, and the first profile-2 example below passes no TLS flag at all.

- **Without `--tls-ca`**, no CA option is passed to the client and the CSMS
  certificate is verified against **the runtime's own bundled root set** —
  the Mozilla-curated public CAs that Bun and Node ship (121 of them on the
  pinned Bun), _not_ the operating system's trust store. That is what a
  publicly-issued certificate needs, so a profile-2 station against a CSMS
  behind a public certificate (Let's Encrypt, a cloud load balancer) connects
  with no TLS flag at all. A private root installed only in the OS keychain
  is **not** picked up: pass it with `--tls-ca`.
- **With `--tls-ca`**, the bundle **replaces** the default roots rather than
  adding to them, so a station configured with a private CA stops trusting
  public ones. Pass it only for a CSMS whose certificate a public root does
  not chain to, and put every root the station needs in that one file.

Verified on the daemon runtime: a `--tls-ca` holding an unrelated certificate
fails a public `wss://` handshake, so the replacement is real and not a
Node-only detail.

Certificate verification is on whenever TLS is in play; nothing here turns it
off. `rejectUnauthorized: false` exists only as an explicit per-connection
override and logs a warning when used.

### Per-charge-point TLS trust (#1144)

`--tls-ca` and `tlsCaPath` read a PEM file on the daemon's disk. A daemon that
hosts several charge points can instead give **each charge point its own trust
anchors**, chosen from the shared [TLS root
registry](control-plane.md#tls-root-registry-1143) (`tls_root.import`):

```json
{
  "cpId": "CP-A",
  "wsUrl": "wss://csms.example/ocpp",
  "securityProfile": 2,
  "authorizationKey": "0123456789abcdef",
  "tlsTrust": {
    "mode": "custom-only",
    "rootFingerprints": ["<sha-256 of root A>"]
  }
}
```

- **`default`** (what omitting `tlsTrust` means): the runtime's own roots,
  plus whatever the process environment adds (`NODE_EXTRA_CA_CERTS`, and on
  Bun `SSL_CERT_FILE`). Nothing changes for an existing charge point.
- **`custom-only`**: the listed roots **replace** the defaults for this charge
  point only. There is no fallback: a CSMS chain anchored elsewhere is
  refused at the TLS handshake, including when the process environment would
  trust it. One root, several roots, and the unrelated-root case were
  measured on Bun and Node ([spike](../analyses/per-charge-point-tls-trust.md)).
- Refused as `invalid_params`: `custom-only` with no roots, a fingerprint that
  is not in the registry, `default` with roots, and `tlsTrust` together with
  `tlsCaPath` or `tls.ca` in one request (no silent merge). Hostname
  verification is never touched.
- `cp.update` without `tlsTrust` keeps the choice; `{ "mode": "default" }`
  takes it back. An update rebuilds the charge point (its socket closes) and
  it dials again with the new trust when `autoConnect: true` is sent, as for
  any other update. A restart restores the choice from the state database.
- `cp.probe` takes the same `tlsTrust`, so a check answers for the station the
  request describes. Profile 3's client certificate and key are independent
  of this choice (`tlsCertPath` / `tlsKeyPath`, or inline `tls`).
- Browser Local mode cannot do this (the browser's own trust store always
  applies), and neither does the single-charge-point CLI, which has no
  registry: use `--tls-ca` there.
- A root cannot be deleted from the registry while a charge point selects it.

### The CSMS gets a vote

Profiles 2/3 settle what the **station** does. They cannot settle what the
CSMS accepts, and a correctly configured profile-2 station can still be
refused.

The common case is a CSMS behind a TLS-terminating proxy: the edge decrypts,
so the CSMS itself sees a cleartext connection. A CSMS that enforces the
security profile then considers the connection insecure and rejects the
station — typically `401` on the WebSocket upgrade, which surfaces as
`Expected 101 status code` (in the close reason, code 1002, on Bun 1.4.3; in
the error message, followed by the status, on Bun 1.4.4) and looks like a
station-side fault.
Making it accept means configuring the CSMS to read the original protocol
from a forwarded header; the setting is CSMS-specific (SteVe, for one, has a
protocol-header-from-proxy setting that is empty by default). Check the CSMS
documentation.

Turning that setting on moves a security decision onto a header, so it is
only safe under two conditions, and both belong to the deployment rather than
to the station:

- **The proxy strips whatever the client sent.** `Forwarded` and
  `X-Forwarded-Proto` arrive from the network; unless the TLS-terminating
  proxy overwrites them, a station can claim `proto=https` over a cleartext
  connection and be granted a profile it never earned.
- **The CSMS trusts them only from that proxy.** A CSMS reachable other than
  through the edge must not honour the header on those paths.

The same reasoning covers the daemon's own
`--trust-forwarded-headers` ([Access control](access-control.md)).

**Configure the CSMS first, then switch the station over.** In the other
order the station is locked out in between.

The whole case — symptom, why the edge causes it, a three-probe procedure
that proves which side is at fault, the ordering trap, and the two edge
behaviours that bite afterwards (idle timeouts versus `HeartbeatInterval`;
a publicly-issued certificate needing no `--tls-ca`) — is written up with
measurements in [OCPP 1.6 security profile 2 against a CSMS behind a
TLS-terminating edge](https://gist.github.com/juherr/2c5ca12a562a07f7a0da7ccbbb46b160)
(juherr, 2026-09-03; simulator 0.7.8 against SteVe 3.14.1 behind Traefik
and Cloudflare). The witness probe there — a profile-1 station with the same
credentials answering `101` — is what rules the password out before the
proxy is suspected.

## Examples (against SteVe)

```bash
# Profile 1: ws + Basic Auth against a SteVe on the same host
ocpp-cp-sim --ws-url ws://localhost:8080/steve/websocket/CentralSystemService/ \
            --cp-id CP001 --security-profile 1 \
            --authorization-key 0123456789abcdef

# Profile 1 behind a TLS-terminating proxy: wss is kept as configured
ocpp-cp-sim --ws-url wss://steve.example.com/steve/websocket/CentralSystemService/ \
            --cp-id CP001 --security-profile 1 \
            --authorization-key 0123456789abcdef

# Profile 2 against a public certificate: no TLS flag needed, the system
# trust store verifies the CSMS
ocpp-cp-sim --ws-url wss://steve.example.com/steve/websocket/CentralSystemService/ \
            --cp-id CP001 --security-profile 2 \
            --authorization-key 0123456789abcdef

# Profile 2 against a private CA: --tls-ca REPLACES the public roots
ocpp-cp-sim --ws-url wss://steve.internal.example/steve/websocket/CentralSystemService/ \
            --cp-id CP001 --security-profile 2 \
            --authorization-key 0123456789abcdef \
            --tls-ca ./certs/csms-ca.pem

# Profile 3: wss mutual TLS
chmod 600 ./certs/cp001.key
ocpp-cp-sim --ws-url wss://steve.example.com/steve/websocket/CentralSystemService/ \
            --cp-id CP001 --security-profile 3 \
            --tls-ca ./certs/csms-ca.pem \
            --tls-cert ./certs/cp001.crt \
            --tls-key ./certs/cp001.key \
            --cpo-name "Example CPO"
```

## Security extension messages and keys

Security extension configuration keys include `SecurityProfile`,
`AuthorizationKey`, `AdditionalRootCertificateCheck`,
`CertificateSignedMaxChainSize`, `CertificateStoreMaxLength`, and `CpoName`.
`CertificateSignedMaxChainSize` is reported only: nothing enforces it.
2.x stations also carry the
[SecurityCtrlr variables](#securityctrlr-variables).
The simulator can send `SecurityEventNotification` and `SignCertificate`,
handle inbound `CertificateSigned`, and exposes the JSON-mode / RPC commands
`security_event_notification` and `sign_certificate`, plus the 2.x-only
`get_15118_ev_certificate`
([Control plane](control-plane.md#cp-command-methods)).

Certificate-handling quirks (RSA vs EC CSR keys, PEM line endings, accepted
signature algorithms, hidden `CpoName`) can be armed from a scenario with the
`certQuirks` node and its `octt` preset — see
[Scenario format → certificate quirks](scenario-format.md#inboundpolicy-and-certificate-quirks-notes).

### Changing `AuthorizationKey` and `SecurityProfile` (1.6)

`ChangeConfiguration` of these two keys reaches the transport (#724). The
station side of the 1.6 security whitepaper (edition 4) is A01.FR.01/02 (the
password lives in `AuthorizationKey`, set by `ChangeConfiguration`) and A05;
A01.FR.03/04 are the CSMS's rules (after `Accepted` it stops accepting the old
password, after `Rejected`/`NotSupported` it keeps it).

- **`AuthorizationKey`**: after `Accepted` the stored value is what every later
  connection attempt sends as the Basic Auth password on profiles 1 and 2: the
  next reconnect, a `Reset`, a TriggerMessage-driven reconnect. The legacy
  `--basic-auth-*` credentials of profile 0 are not replaced by it. The station
  does not reconnect by itself; the CSMS, which no longer accepts the old
  password, closes the link.
  - While the profile is 1 or 2 a value that is neither 16 to 20 bytes
    written as 32 to 40 hex digits nor a plain key of 16 to 20 printable
    characters (whitepaper §7.2: at least 16 bytes, at most 40 hex digits;
    the connection code takes both shapes, #839) is `Rejected` and the old
    key is kept: the transport cannot derive
    the password from it, and every later connection attempt would fail. The
    reconnect loop also survives a key that became unusable some other way: the
    attempt is logged as an error and retried with backoff.
  - The key survives a daemon restart: the charge point's registry row is
    updated with every accepted change (and with the A05.FR.08 fallback), and a
    restart or `cp.update` that omits the field rebuilds the station from it.
    A standalone CLI process that is given `--authorization-key` /
    `--security-profile` on every start takes those flags over the stored value.
- **`SecurityProfile`**: the value is checked first and answered `Rejected`,
  leaving the profile unchanged, when
  - it is greater than 1 and lower than or equal to the current one
    (A05.FR.01; 1.6 has no `AllowSecurityProfileDowngrade`, so a 3 → 2
    downgrade is refused too; the 2.x variable only governs `SetNetworkProfile`);
  - it is lower than the current one and 0 or 1 (A00.FR.005 and §7.8: the
    profile is never lowered to 1 or below over OCPP). An unchanged 0 or 1
    matches neither rule and is `Accepted`;
  - it is 1 or 2, higher than the current one, and the stored `AuthorizationKey`
    does not meet §7.2 (A05.FR.02);
  - it is 2 or 3, higher than the current one, and the station has no
    CentralSystemRoot its TLS connection validates the CSMS with, which today
    is `--tls-ca` (A05.FR.03). A root installed with `InstallCertificate` does
    not join the connection's TLS trust, so it is not counted: the upgrade
    would be `Accepted` and then fail to connect;
  - it is 3 and the station has no currently valid ChargePointCertificate (a
    stored Charging Station chain, or `--tls-cert`) (A05.FR.04).

  A valid upgrade answers `Accepted` (A05.FR.05, not `RebootRequired`). Once
  that answer is written the station disconnects and reconnects with the new
  profile (A05.FR.06/07, the same teardown as `Reset`, which also drops the
  reservations and the charging profiles). If that connection does not open,
  the previous profile is put back and the next attempt uses it (A05.FR.08,
  a SHOULD); an operator's disconnect, a dispose or a newer switch ends that
  fallback. The new profile is written to the registry row like the key. The
  initial profile from `--security-profile` is not a `ChangeConfiguration` and
  is not checked.
  A charge point without the WebSocket security extension (OCPP-S SOAP) has no
  guard and keeps answering `RebootRequired` without reconnecting.

## Certificate store

Each charge point keeps one certificate store
(`packages/core/src/cp/domain/security/CertificateStore.ts`), shared by every OCPP version.
It holds three things:

- **Trust anchors** installed by `InstallCertificate`, each with its
  `certificateHashData` (SHA-256), computed once at install time.
- **Signed chains** received by `CertificateSigned`, leaf first. Each member
  is hashed against its issuer: the next member of the chain, else an
  installed root with that subject, else the member itself.
- **Pending CSRs**, one per signing use. They are kept in memory only.
- **OCSP responses** (2.x M06), one per certificate asked about, in memory
  only.

`serialNumber` in hash data is the lower-case hex serial without leading
zeroes (`a`, not `0a`), as the whitepaper and the 2.x
`CertificateHashDataType` ask (#537). A CSMS may send either form: matching
compares both sides without leading zeroes, and rows a state database
holds from before #537 are read back in the new form.

The store keeps the private key of a CSR it generated in memory only, never
in the state database, a snapshot or a log line, so the key cannot leave the
station (whitepaper and 2.x A02.FR.05). A returned chain is matched to its
CSR by public key. Once the chain is accepted the key stays bound to its
leaf: on 2.x it is what the station presents as its renewed TLS client
certificate ([Renewed client certificate](#renewed-client-certificate),
#537). A replaced, deleted or reset chain drops its key, and a chain signed
for a CSR the caller supplied has none.

A certificate is malformed when its DER continues past the encoded structure.
`@peculiar/x509` 3 throws on those trailing bytes, where version 2 accepted
them. In 1.6 and 2.x, such a certificate makes `InstallCertificate` answer
`Rejected` and makes the whole chain of a `CertificateSigned` malformed. A
state database written by an older release may still hold such a root. It
stays listed, and `DeleteCertificate` removes it by its hash data. It never
counts as the issuer of a chain member, so it does not block a later
`CertificateSigned`.

### Certificate uses

The store speaks a version-neutral set of uses. Each version maps onto it
explicitly (`packages/core/src/cp/infrastructure/transport/certificateUseMapping.ts`), and a
value that a version does not define is refused, not coerced.

| Domain use                    | 1.6 Security Whitepaper        | 2.0.1                         | 2.1                           |
| ----------------------------- | ------------------------------ | ----------------------------- | ----------------------------- |
| `CsmsRootCertificate`         | `CentralSystemRootCertificate` | `CSMSRootCertificate`         | `CSMSRootCertificate`         |
| `ManufacturerRootCertificate` | `ManufacturerRootCertificate`  | `ManufacturerRootCertificate` | `ManufacturerRootCertificate` |
| `V2GRootCertificate`          | —                              | `V2GRootCertificate`          | `V2GRootCertificate`          |
| `MORootCertificate`           | —                              | `MORootCertificate`           | `MORootCertificate`           |
| `OEMRootCertificate`          | —                              | —                             | `OEMRootCertificate`          |
| `ChargingStationCertificate`  | implicit (single use)          | `ChargingStationCertificate`  | `ChargingStationCertificate`  |
| `V2GCertificate`              | —                              | `V2GCertificate`              | `V2GCertificate`              |
| `V2G20Certificate`            | —                              | —                             | `V2G20Certificate`            |

`V2GCertificateChain` (2.x) is a `GetInstalledCertificateIds` query over the
stored V2G chains, `V2GCertificate` and, on 2.1, `V2G20Certificate`: each
chain is reported as its leaf, with the sub-CAs as `childCertificateHashData`
(M03.FR.05). It cannot be installed.

### OCPP 1.6 behaviour

- `InstallCertificate` answers `Accepted`, or `Rejected` for a malformed
  certificate (whitepaper M05.FR.06) or when the store already holds
  `CertificateStoreMaxLength` trust anchors (M05.FR.03). It answers `Failed`
  when the state database refuses the row (M05.FR.04): nothing is installed.
  Signed chains do not count toward that limit. Installing the same
  certificate twice keeps two entries: the whitepaper says nothing about a
  reinstall.
- `GetInstalledCertificateIds` answers `Accepted` with the hash data of every
  trust anchor of the requested type, in install order, or `NotFound`.
- `DeleteCertificate` removes the first trust anchor whose hash data matches
  (hex compared case-insensitively) and answers `Accepted`. Otherwise it
  answers `NotFound`. Signed chains are not searched, so the hash of the
  Charge Point certificate answers `NotFound` and that certificate cannot be
  deleted (whitepaper M04.FR.05). A `CentralSystemRootCertificate` that
  validates the current connection answers `Failed` and stays installed
  (whitepaper M04.FR.06, #537). That is one equal (DER) to the root that
  validates a `wss://` connection that verifies the server. Where the client
  can read the server's chain (the Node `ws` client) that is the one
  self-signed root the chain ends in, so another `--tls-ca` root is deleted
  with `Accepted` (#563). Bun's native client (the daemon and the image) and
  the browser cannot read it, so every `--tls-ca` certificate counts as in
  use there. Over `ws://`, without `--tls-ca` (the runtime's trust store
  validates) or with verification off, no root is in use. 2.x has no such
  rule.
- `CertificateSigned` checks the chain first (A02.FR.06, #732): every
  certificate is inside its validity period, each is signed by the next, when
  `CentralSystemRootCertificate`s are installed the top certificate is one of
  them or is signed by one, and, when a CSR is pending, the leaf carries its
  public key (a CSR given to `sign_certificate` is pending too). The
  Certificate Properties (key usage and the like) are not inspected. A chain
  that fails any check, does not parse, or fails the signature-algorithm
  quirk is answered `Rejected`, discarded (the stored chain is kept), and
  followed by a `SecurityEventNotification` of type
  `InvalidChargePointCertificate` once the answer is written (A02.FR.07). A
  valid chain is `Accepted` with no event, leaves the CSR pending, and
  replaces the previous chain, so a persisted store keeps one chain; no 1.6
  message reads it back. A chain pushed with no CSR pending skips only the
  key comparison.
- The 1.6 dispatcher starts each CALL without waiting for the previous
  one, so the answer of an async handler (`InstallCertificate`,
  `CertificateSigned`) can follow the answer to a later CALL. The store
  still runs certificate operations one at a time: a
  `GetInstalledCertificateIds` or `DeleteCertificate` sent right after an
  `InstallCertificate`, without waiting for its answer, sees the installed
  certificate.

### Security events on 1.6

The whitepaper's table marks 15 event types critical: `FirmwareUpdated`,
`SettingSystemTime`, `StartupOfTheDevice`, `ResetOrReboot`,
`SecurityLogWasCleared`, `MemoryExhaustion`, `TamperDetectionActivated`,
`InvalidFirmwareSigningCertificate`, `InvalidCentralSystemCertificate`,
`InvalidChargePointCertificate`, `InvalidTLSVersion`, `InvalidTLSCipherSuite`,
`MaintenanceLoginAccepted`, `MaintenanceLoginFailed` and
`DiscardedRenewedClientCertificate` (`InvalidFirmwareSignature` is not critical
on 1.6, unlike 2.x). The station treats them as follows (#734):

- A critical event raised while the station cannot send it (no connection, or
  the boot not `Accepted` yet) is queued with the timestamp it was raised
  with, and sent oldest first right after the next `Accepted` boot, before the
  status fan-out (A04.FR.01/02). The queue is the one of the transaction
  messages (`pending_messages`), so it survives a restart with `--state-db`.
  A critical event in flight when the socket closes is queued too. A
  non-critical type, a vendor's own included, is dropped while offline.
- `ResetOrReboot` is raised by every `Reset` (Soft and Hard) and sent after the
  boot that follows it, with the reset reason as `techInfo`.
- `StartupOfTheDevice` is sent once per process start, once per `Reset` and
  once per power restore (`restorePower`, #455), on the first `Accepted` boot
  after it. A reconnect after a dropped socket and a
  boot answered to a `TriggerMessage` are not startups and send none.
- Both automatic events keep the `SecurityProfile >= 1` gate: a profile-0
  station sends neither. This is a decision, not a requirement of the
  whitepaper; the gate predates #734 and was kept. The other critical events
  have no such gate: `FirmwareUpdated` (#776) and
  `InvalidChargePointCertificate` (#769) are sent at profile 0 too (#839).
- A change of `AuthorizationKey` or `SecurityProfile` is recorded in the
  [security log](#security-log) as `ReconfigurationOfSecurityParameters`,
  naming the key, never its value (A01.FR.11/12). It is not critical, so it is
  not sent.

### Security log

Every security event the station raises, critical or not, sent, queued or
dropped, goes to a per-station security log first (2.0.1 A04.FR.04, the
1.6 whitepaper alike), and so does the change of a security parameter
(`ReconfigurationOfSecurityParameters`, above). The log is kept in memory and
rolls at 1000 entries; it does not survive a restart. Each entry has
`timestamp`, `type` and `techInfo`. `GetLog` with `logType` `SecurityLog`
uploads it as `<cpId>-SecurityLog-<requestId>.jsonl`, one entry per line,
limited to `oldestTimestamp`..`latestTimestamp` (N01.FR.02), when
`RealLogUpload` is on; see [diagnostics and log upload](diagnostics-and-log-upload.md).
Not raised yet although the simulator has the trigger:
`FailedToAuthenticateAtCsms` (a refused upgrade), `InvalidCsmsCertificate`,
`InvalidTLSVersion` and `InvalidTLSCipherSuite` (a failed TLS handshake),
`SettingSystemTime`. A CALL that fails inbound validation (any
`inboundValidation` mode on 1.6, always on 2.x) is logged as
`InvalidMessages` with the action and the error code; not critical, so not
sent. Over SOAP no
security event is raised.

### OCPP 2.0.1 and 2.1 behaviour

Since #456 the 2.x handlers work on the same store
(`packages/core/src/cp/infrastructure/transport/v201/certificatesV201.ts`). 2.0.1 and 2.1
share them; each registry builds them with its own use mapping. A value a
version does not define (`OEMRootCertificate`, `V2G20Certificate` on 2.0.1)
fails that version's schema validator and gets a `FormationViolation`
CALLERROR.

- `InstallCertificate` answers `Accepted` once installed (M05.FR.02), or
  `Rejected` for a certificate that does not parse (M05.FR.07) or when the
  store already holds `CertificateStoreMaxLength` trust anchors (M05.FR.06).
  The limit is the 1.6 key, which plays `CertificateEntries.maxLimit`;
  `SecurityCtrlr.CertificateEntries` reports the same trust-anchor count
  (#537, [SecurityCtrlr variables](#securityctrlr-variables)). A
  certificate already installed (same hash data) is replaced
  and answered `Accepted`, even when the store is full (M05.FR.17). It
  answers `Failed` when the state database refuses the row (M05.FR.03): the
  store keeps what it held before, a replaced copy included.
- `GetInstalledCertificateIds` answers `Accepted` with one
  `certificateHashDataChain` entry per installed certificate matching
  `certificateType`, or per installed certificate when it is absent
  (M03.FR.03/04). Otherwise it answers `NotFound` (M03.FR.02).
  `V2GCertificateChain` lists each stored V2G chain as its leaf, with the
  sub-CAs as `childCertificateHashData` (M03.FR.05). On 2.1 that covers the
  `V2GCertificate` and `V2G20Certificate` chains, in install order: 2.1 has
  no query value of its own for ISO 15118-20 certificates (#537). A 2.0.1
  station reading a 2.1 station's state database leaves a
  `V2G20Certificate` chain out. The schema allows 4
  children: any further sub-CA is left out, with a WARN log. A certificate
  whose use the version has no name for is left out too. This happens when a
  2.1 station installs an `OEMRootCertificate` and a 2.0.1 station later
  reads the same state database.
- `DeleteCertificate` searches the trust anchors, then the signed chains. It
  answers `Accepted` once deleted (M04.FR.02) and `NotFound` for an unknown
  hash (M04.FR.04). For the Charging Station certificate it answers `Failed`
  (M04.FR.06). Deleting a member of a V2G chain removes the whole chain,
  which M04.FR.08 allows.
- `CertificateSigned` splits `certificateChain` into PEM certificates, leaf
  first. It answers `Accepted` only when a CSR is pending for the chain's use and the
  leaf carries that CSR's public key and the A02.FR.06 checks pass (validity
  of every chain member, Certificate Properties, operator hierarchy; #587,
  below). The chain then replaces any
  older chain of the same use, and the CSR is no longer pending. An absent
  `certificateType` means the Charging Station certificate: per the field
  description, the certificate then serves both the CSMS and the 15118
  connection, and the simulator has no 15118 stack. On 2.1 a `requestId`
  the station never issued is answered `Rejected` first (A02.FR.26,
  A03.FR.22; #720): nothing is stored, the CSR stays pending, the back-off
  goes on and no security event is sent; an absent `requestId` is handled as
  below, the field being optional. In every other case the
  answer is `Rejected`, nothing is stored, and the CSR stays pending. Once
  that answer is written, the station sends a `SecurityEventNotification` of
  type `InvalidChargingStationCertificate` (A02.FR.07). Its `techInfo` gives
  the reason: a malformed chain, no pending CSR, or a key mismatch. The spec
  does not name the case of a chain without a pending CSR. Rejecting it is
  this simulator's reading: such a chain cannot be checked against a key
  the station generated. The certificate quirks
  (`requiredCertificateSignatureAlgorithms`) are not applied on 2.x. A
  `certificateChain` longer than `MaxCertificateChainSize` characters is
  `Rejected` before it is parsed, with no security event (A02.FR.16: SHALL
  on 2.0.1, MAY on 2.1, applied on both). Only an `Accepted` chain ends the
  resend back-off of that use's CSR; a rejected one leaves it running (see
  **Resend back-off** below). An accepted V2G chain is followed by `GetCertificateStatus` (M06.FR.07); an
  accepted Charging Station certificate, on a security-profile-3 station, by
  a reconnection that presents it
  ([Renewed client certificate](#renewed-client-certificate)).
- `sign_certificate` ([Control plane](control-plane.md#cp-command-methods))
  sends a `SignCertificateRequest`. It carries the `csr` given (at most 5500
  characters, the schema's bound; a longer one is refused as invalid
  params), or one the
  store generates with the certificate quirks' key algorithm and line endings
  and `CpoName`. That CSR becomes the pending Charging Station certificate
  CSR. `certificateType` is omitted, and so is the optional 2.1
  `hashRootCertificate`. On 2.1 every SignCertificate carries a `requestId`
  (A02.FR.24, A03.FR.20; #720), a number the station issues, kept with the
  request so a back-off resend of the same CSR repeats it; 2.0.1 has no such
  field and sends none. A given CSR that does not parse is
  still sent, with a WARN log, but no `CertificateSigned` can match it. It is
  sent once and does not become the pending CSR: a CSR already pending keeps
  its back-off and stays the one resent.
- `TriggerMessage` with `SignChargingStationCertificate` or
  `SignV2GCertificate` answers `Accepted` (#537). Once the answer is written
  (F06.FR.04) the station generates a new key pair and CSR (A02.FR.02) and
  sends a `SignCertificateRequest` whose `certificateType` names the
  triggered certificate (A02.FR.03, A02.FR.13). On 2.1 the same applies
  to `SignV2G20Certificate` (`certificateType` `V2G20Certificate`) and to
  `SignCombinedCertificate` (F06.FR.08, #553): the latter sends one new CSR
  with `certificateType` omitted, which the 2.1 enum describes as a
  certificate for both the 15118 connection and the CSMS connection. The
  simulator has no 15118 stack, so the chain that answers (with or without
  a `certificateType` in `CertificateSigned`) is stored as its Charging
  Station certificate. The CSR is the pending one and is resent by the
  back-off, unchanged. 2.0.1 has no V2G20 certificate, and its
  `SignCombinedCertificate` still answers `NotImplemented`.
- The `SignCertificateResponse` status is logged: `Accepted` at INFO, any
  other status at WARN. A `Rejected` answer (A02.FR.12) leaves the CSR
  pending, since A02 has no rule to discard it. An answer to a request
  whose CSR a newer one replaced, or to a given CSR that does not parse, is
  logged at INFO and otherwise ignored: it neither starts nor ends the
  back-off.
- **Resend back-off** (A02.FR.17-19, #537). After an `Accepted`
  `SignCertificateResponse`, the station waits `CertSigningWaitMinimum`
  seconds for `CertificateSigned`. When none came and the CSR is still
  pending, it resends the same request (same CSR). Every expiry doubles
  the wait, which restarts as the resend goes out: W, 2W, 4W… (A02.FR.18).
  A wait longer than a timer can hold (about 24.8 days) is waited out in
  full. A resend answered with a CALLERROR, or not at all, does not hold the
  sequence back. After `CertSigningRepeatTimes` resends it stops until a
  `TriggerMessage` starts over (A02.FR.19). The limit is read at each
  expiry: lowered to the resends already sent or below, no further one goes
  out. One sequence runs per
  certificate use. It ends on an `Accepted` `CertificateSigned` for that use
  and on a non-`Accepted` answer to the current `SignCertificate` request.
  A chain rejected for most reasons (over `MaxCertificateChainSize`,
  malformed, a public-key mismatch, no pending CSR, an unsupported
  `certificateType`) leaves it running, still bounded by
  `CertSigningRepeatTimes`; a chain answering a CSR a newer one replaced is
  such a mismatch. A02.FR.17 asks about a `CertificateSigned` "for this
  CSR", so only a chain whose leaf matches the pending CSR's key can end the
  sequence by itself: `Accepted`, or `Rejected` because the leaf is not
  valid (A02.FR.07, A02.FR.20, #587), after which no `SignCertificate` goes
  out until the CSMS sends a `TriggerMessage`.
  **A02.FR.06 checks (#587, #847).** The key is checked first, then in
  this order:
  1. _Validity of every chain member._ A leaf or sub-CA whose `notAfter` has
     passed, or whose `notBefore` is still ahead, is `Rejected` on 2.0.1 and
     2.1 alike (the A02.FR.06 texts are identical). The current date is
     the station's clock.
  2. _Certificate Properties_ (A00.FR.501-511, the SHALL rules; the key, serial
     and `O` checks apply to every chain member, the `CN` rule to the leaf
     only): an RSA key of at least 2048 bits or an elliptic curve of at least 224
     bits (A00.FR.502/503), a serial number (A00.FR.508), an `O` RDN
     (A00.FR.509), and for the leaf of a Charging Station certificate a `CN` that is
     not a URL or an IP address (A00.FR.511). The SHOULD rules (signature
     algorithm, hash, Key Usage; A00.FR.505/506/512) are not checked.
  3. _Hierarchy_ (Certificate Hierarchy, A00.FR.6xx): each member must be
     signed by the next, and the last must be an installed root or signed by
     one. The roots are the installed `CSMSRootCertificate` entries for the
     Charging Station certificate and the `V2GRootCertificate` entries for a
     V2G certificate. A station with no root of that kind installed cannot
     tell which hierarchy it belongs to, so only the links inside the chain
     are checked then (decision recorded in #847; an installed root the
     parser cannot read is ignored).

  Any failure discards the certificate, stores and switches to nothing, and
  an `InvalidChargingStationCertificate` security event follows the answer,
  with the reason in `techInfo` (A02.FR.07). This is what 2.0.1 Part 6
  TC_A_14_CS (`invalid_signingCertificate`) expects. Because the leaf's key
  matched, the failure also ends the `SignCertificate` resends (A02.FR.20).
  the same resend count, so a sequence that reached
  `CertSigningRepeatTimes` or ended does not start over on a reconnect. A
  request the close left unanswered was never accepted and starts no wait.
  `sign_certificate` gets the same back-off, except for a given CSR that
  does not parse.

- **`GetCertificateStatus`** (M06, #537). The station asks the CSMS for the
  OCSP status of its V2G certificates (`V2GCertificate`, 2.1
  `V2G20Certificate`): after an accepted V2G `CertificateSigned`, for the
  certificate and its sub-CAs (M06.FR.07); after every accepted boot
  (M06.FR.06); then every week while connected (M06.FR.10). One request per
  certificate. `ocspRequestData` is the certificate's hash data plus the
  OCSP URL of its Authority Information Access extension. A certificate
  without one is not asked about (OCPP requires a `responderURL`), and one
  longer than the schema allows (512 characters on 2.0.1, 2000 on 2.1) is
  skipped with a WARN. An `Accepted` answer's `ocspResult` is cached for
  that certificate, in memory (M06.FR.02/03); `Failed` keeps the previous
  entry and logs a WARN (M06.FR.04). Deleting or replacing the chain drops
  the responses cached for its certificates, except a certificate another
  stored chain still holds, such as a shared sub-CA. The cached response is
  not used elsewhere: the simulator has no ISO 15118 stack to hand it to.
- `security_event_notification` ([Control plane](control-plane.md#cp-command-methods))
  sends an A04 `SecurityEventNotificationRequest` with the given `type`
  (at most 50 characters), the current `timestamp` and the optional
  `techInfo` (at most 255), the bounds of the 1.6 whitepaper, 2.0.1 and
  2.1 schemas; a longer value is `invalid_params` (#537; before, a WARN
  only). On 2.x, success means the CALL was handed over and written, not that
  the CSMS answered it. While offline (A04.FR.02, #552), a critical event is
  queued in the 2.x
  [offline queue](ocpp-versions-and-transports.md#e11-offline-queue-for-transactionevent)
  (#528) with the time it happened and sent after the next Boot Accepted;
  the call succeeds once it is queued. Critical are the 16 types whose
  "Critical" column is Yes in the Security Events table of the Part 2 Appendices (2.0.1 edition 4 and 2.1
  edition 2 list the same ones; the 1.6 Security Whitepaper edition 4 has its own
  table with 1.6 names, where `InvalidFirmwareSignature` is not critical): `FirmwareUpdated`, `SettingSystemTime`, `StartupOfTheDevice`,
  `ResetOrReboot`, `SecurityLogWasCleared`, `MemoryExhaustion`,
  `TamperDetectionActivated`, `InvalidFirmwareSignature`,
  `InvalidFirmwareSigningCertificate`, `InvalidCsmsCertificate`,
  `InvalidChargingStationCertificate`, `DiscardedRenewedClientCertificate`,
  `InvalidTLSVersion`, `InvalidTLSCipherSuite`, `MaintenanceLoginAccepted`
  and `MaintenanceLoginFailed`. Any other type, a vendor's own included, is
  dropped while offline. A critical event whose CALL the pipeline drops
  after the socket was seen up (`socket_closed`, `write_failed`) is queued
  the same way; a behavior drop, a full pipeline queue and a disposed
  handler stay dropped. A queued event that the socket accepts on the
  replay but then loses mid-write is not queued again. The queue keeps at most
  1000 such events per charge point and drops the oldest past that, with
  one `warn` at the first drop and one with the count at the replay. A
  dropped CALL (a non-critical event offline, or the network-simulation
  pipeline dropping it) answers `disconnected` on the
  control plane and the MCP tool, like a dropped first
  `get_15118_ev_certificate` CALL, and fails in JSON Lines mode. 1.6 still
  answers success once the CALL is queued or the boot gate suppressed it, and
  SOAP once it is logged: a non-critical 1.6 CALL dropped after that, the
  socket closing for one, is only logged, so that success does not say it
  reached the CSMS. A critical 1.6 event is queued instead, see
  [Security events on 1.6](#security-events-on-16). A 2.x `Reset` of the whole
  station (B11, and a Reset `OnIdle` that comes due, B12) raises
  `ResetOrReboot` with the boot reason (`RemoteReset`, `ScheduledReset`) as
  `techInfo`; it is queued and sent after the reboot's `Accepted` boot. Like
  `StartupOfTheDevice`, it keeps the `SecurityProfile >= 1` gate of 1.6.

#### Get15118EVCertificate relay

In M01 (certificate installation) and M02 (certificate update) an EV sends
an ISO 15118 `CertificateInstallationReq` or `CertificateUpdateReq`, and the
station forwards it to the CSMS with `Get15118EVCertificateRequest`
(M01.FR.01, M02.FR.01). The simulator has no EV link and no EXI codec, so
`get_15118_ev_certificate`
([Control plane](control-plane.md#cp-command-methods), #537) stands in for
the EV: the caller supplies the base64 EXI request and receives the CSMS's
answers.

- The parameters are the request's fields, sent as given:
  `iso15118SchemaVersion`, `action` (`Install` / `Update`), `exiRequest`
  (base64, up to 11000 characters) and the 2.1
  `maximumContractCertificateChains` and `prioritizedEMAIDs`. The station
  checks them against its version's schema before sending: on 2.0.1 the
  2.1 fields and an `exiRequest` over 5600 characters are `invalid_params`,
  and nothing is sent. 1.6 and SOAP stations have no such message and
  answer `invalid_params` too.
- The caller picks the ISO 15118 version: M01.FR.02/03 and M02.FR.02 tie
  the 2.1 fields and the Install / Update choice to the EV's protocol,
  which only the caller knows.
- The result is `{ responses, callError?, noAnswer? }`: every CALLRESULT
  payload as the CSMS sent it, in order. A CALLERROR is an answer too: it
  comes back as `callError` and ends the relay.
- With `maximumContractCertificateChains` (a 2.1 ISO 15118-20 session) the
  station sends the same request again while an `Accepted` answer says
  `remainingContracts` > 0 (2.1 M01.FR.06). It stops early when
  `remainingContracts` does not go down (M01.FR.07 has the CSMS decrease
  it), after `maximumContractCertificateChains` requests (at least one), and
  when the 25 s the relay allows for all requests together run out: no
  request is sent once they have, and the relay ends with
  `noAnswer: "timeout"`. Without the field the request is sent once.
- A first request with no answer is an error: `timeout`, or `disconnected`
  when it never reached the wire or the socket closed. A later one ends
  the relay with the answers already had and `noAnswer`.

The EXI answer goes to the caller, not to an EV, so two station duties have
no simulator behaviour: rewriting `RemainingContractCertificateChains` in the
EXI answer (2.1 M01.FR.05) and indicating a failure to the EV when the CSMS
does not answer in time (M01 / M02 error handling).

#### Renewed client certificate

When `CertificateSigned` installs a new Charging Station certificate, the
station switches to it by reconnecting the websocket and TLS connection
with it (A02.FR.08, #537). This applies to a security-profile-3 station,
whose client certificate it replaces; other profiles have none and stay
connected.

- The station presents the stored chain, leaf first, with the private key
  of the CSR it generated. The `--tls-ca` and server-name settings do not
  change.
- The station presents a renewed certificate only while the store holds
  its key. A chain signed for a CSR the caller passed to
  `sign_certificate` has none, and neither has the store once its
  Charging Station chain is replaced by such a chain or removed: the
  station then forgets every renewed certificate, the confirmed one
  included, and presents `--tls-cert` again from its next connection.
  The A02.FR.28 fallback below is the one exception: it presents the
  previous certificate with its key although the renewal already replaced
  that certificate's chain in the store. The spec imposes it.
- `CertificateSigned` refuses a certificate whose `notBefore` is ahead
  (A02.FR.06, above), so a stored identity is valid when it is handed over
  and the station does not wait for a `notBefore` (the timer that did was
  removed, #847). A `cp.delete` cancels the wait for transaction messages
  in flight before the reconnect, and so does a `cp.update`, which replaces
  the charge point: the replacement holds no key, and presents
  `--tls-cert`, as after a restart. A second `CertificateSigned`
  while the first is still being read supersedes it.
- A station that is not connected then (reconnect back-off, a simulated
  outage, a manual disconnect) does not reconnect for it: it presents the
  renewed certificate at its next connection, on that connection's timing.
- The renewed certificate is handed to the transport as soon as the chain is
  stored, as the next connection's certificate, before the `CertificateSigned`
  answer is written (#564). Only the reconnect of an open connection waits for
  the answer, so the answer goes out on the connection that received the
  request. An answer that never reaches the wire (network-simulation latency
  holds it and the operator disconnects) therefore does not lose the switch:
  the next connect presents the renewed certificate, once. The reconnect is
  skipped when the open connection already presents it, and handing the same
  identity over twice changes nothing, so no connect starts another switch.
- A connected station first waits, up to 60 s, until no `TransactionEvent`
  awaits its write (network-simulation latency can hold it), its answer or
  its resend (`MessageAttemptInterval`, E13). The close would not lose
  one: the [E11 offline queue](ocpp-versions-and-transports.md#e11-offline-queue-for-transactionevent)
  takes it and replays it with `offline` set after the next accepted boot.
  Waiting avoids marking offline, and resending, events the CSMS was
  about to settle. Events already queued for their replay are not waited
  for: they replay after the reconnect's boot. Past 60 s it reconnects
  anyway, and the close queues what is still in flight. The
  reconnect is otherwise a full one, as a connection loss would be: the
  station boots again; heartbeat, clock-aligned samples and monitor
  reporting stop until the boot is `Accepted`; reservations, the
  station-level charging profiles, response overrides and a running
  firmware simulation are dropped; non-transaction CALLs awaiting an
  answer are lost; and the weekly OCSP refresh stops. The SignCertificate
  back-off of every use is held until that boot, so a CSR still pending for
  another use goes on being resent after it.
- Until a connection with the renewed certificate has opened, a failed
  attempt makes the next one present the other certificate (2.1 A02.FR.28,
  alternating as B10.FR.08 describes; the reconnect back-off is unchanged).
  An attempt that reached no server (connection refused or unreachable, a
  DNS failure) does not count: it presented no certificate, so the next one
  presents the same certificate as it did, and a CSMS that is only down
  during the switch costs no renewal. Such an attempt is recognised by the
  error event that precedes the close on Bun 1.4.4 (`error.code`
  ECONNREFUSED, ENOTFOUND, EAI_AGAIN, EHOSTUNREACH or ENETUNREACH), by the
  close `1006 Failed to connect` on Bun 1.4.3, and by a `connect` or
  `getaddrinfo` syscall under Node (#1034). Everything else counts: a TLS
  failure, a dropped connection (ECONNRESET, which is how Bun 1.4.4 reports
  a CSMS refusing the client certificate), an attempt that carries no
  detail at all, and an upgrade refused with any HTTP status, since a proxy
  that terminates TLS can refuse a client certificate with one.
  The other certificate is the one in use before the renewal: a renewed
  certificate confirmed earlier, else `--tls-cert`. A02.FR.28 alternates
  once every `NetworkConfigurationPriority` entry has failed; the
  simulator alternates after each failed attempt, which is the same with
  one URL but not with a list of supervision URLs. It does so on 2.0.1
  too, whose A02 has no such rule.
  If the previous certificate connects first, the renewed one is
  discarded at once (2.1 A02.FR.10), with no further attempt, and the
  station keeps the previous one until the next `CertificateSigned`. The
  stored chain stays: the store then holds the discarded certificate's
  chain, unused, while the connection presents the previous one. On 2.1
  the station then sends a `SecurityEventNotification` of type
  `DiscardedRenewedClientCertificate` once that connection's boot is
  `Accepted` (A02.FR.29). 2.0.1 does not define that event type and sends
  none. The simulator discards on 2.0.1 as on 2.1, for one behaviour on
  both: 2.0.1's own A02.FR.10 only says the station MAY discard the old
  certificate once the new one works.
- The key is memory-only, so a restart or a `cp.update` presents
  `--tls-cert` / `--tls-key` again although the state database still
  holds the renewed chain.
- 1.6 does not switch.

In ISO 15118 the V2G (SECC) certificate is the station's TLS server
certificate towards the EV, and A00.FR.428 lets the Charging Station
certificate double as one. The simulator has no EV-facing TLS link, so
neither certificate is presented to an EV.

#### SecurityCtrlr variables

2.x-only keys (#537), read and written through `GetVariables`,
`SetVariables` and `GetBaseReport`; a 1.6 station has none of them.

| Variable                        | Access | Default | Meaning                                                                      |
| ------------------------------- | ------ | ------- | ---------------------------------------------------------------------------- |
| `CertificateEntries`            | R      | `0`     | Installed trust anchors, the set M05.FR.06 limits (signed chains excluded)   |
| `MaxCertificateChainSize`       | R      | `10000` | Longest `CertificateSigned` `certificateChain` accepted, in characters       |
| `CertSigningWaitMinimum`        | RW     | `60`    | Seconds before the first SignCertificate resend (min 1); doubled every time  |
| `CertSigningRepeatTimes`        | RW     | `3`     | Resends before waiting for a `TriggerMessage`; `0` = never resend            |
| `AllowSecurityProfileDowngrade` | RW     | `false` | `SetNetworkProfile` may lower the profile from 3 to 2 (B09.FR.04); see below |

`CertificateEntries` follows the certificate store: the charge point
copies the count into the configuration on every store change, so a
variable monitor on it fires too. `MaxCertificateChainSize` defaults to
the spec's `maxLimit`, also the schema's `maxLength`, so it refuses nothing
a valid frame holds. Both are ReadOnly, so a CSMS cannot change them.
`SecurityProfile` (ReadOnly), `OrganizationName` (ReadWrite, the CSR
subject's `O=`) and
`BasicAuthPassword` (WriteOnly, the 1.6 `AuthorizationKey`, A01.FR.01/02) are
registered too (#704, see [Device Model registry](../entities/device-model.md#required-variables-704)).

#### SetNetworkProfile (B09)

`SetNetworkProfile` validates the profile and stores it in its
`configurationSlot`
([`networkProfiles.ts`](../../packages/core/src/cp/domain/security/networkProfiles.ts)).
It never changes the connection: no reconnect, and `SecurityProfile`,
`MessageTimeout` and the CSMS URL stay as they are (B09 remarks). A stored
profile is used from the next connect, as set out under
[Network profile failover (B10)](#network-profile-failover-b10) below. The
slots live in memory only (a profile can carry passwords), so a restart
empties them.

A refusal is `Rejected` with
`statusInfo.reasonCode` (codes from the 2.1 appendix list; 2.0.1 accepts any
string) and an `additionalInfo` naming the problem (B09.FR.01):

| Condition                                                                                                                                                       | `reasonCode`          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `configurationSlot` outside 0-9                                                                                                                                 | `InvalidConfSlot`     |
| `ocppTransport` is not `JSON`, or `ocppVersion` is not `OCPP20` / `OCPP201` / `OCPP21` (absent is fine on 2.1)                                                  | `UnsupportedParam`    |
| `securityProfile` outside 0-3, `messageTimeout` below 1, profile 2 or 3 with a `ws://` URL, or a 2.1 `basicAuthPassword` that is not 16-40 printable characters | `InvalidNetworkConf`  |
| `ocppCsmsUrl` is not a `ws://` / `wss://` URL, or has a query or fragment                                                                                       | `InvalidURL`          |
| `securityProfile` lower than the current `SecurityProfile`, unless `AllowSecurityProfileDowngrade` is `true` and the change is 3 → 2 (B09.FR.04)                | `NoSecurityDowngrade` |

Otherwise the answer is `Accepted` and the slot's previous profile, if any,
is replaced (B09.FR.02). `apn` and `vpn` are stored as received; the
simulator has no modem or VPN to check them against. The CA and client
certificates that profiles 2 and 3 need are not checked here: they matter
when the profile is used.

#### Network profile failover (B10)

Opt-in: only a station whose `chargerCapabilities` name `networkFailover`
(`"chargerCapabilities": {"connectors": [], "networkFailover": {}}`) has the
three variables below; without it they do not exist and the station connects
to its own URL (`--ws-url` / the configured URL), as before. With it
`OCPPCommCtrlr.NetworkConfigurationPriority` is empty at first, so the station
still uses its own URL until a list is set. Three 2.x variables control it ([`networkProfileFailover.ts`](../../packages/core/src/cp/domain/security/networkProfileFailover.ts)):

| Variable                           | Access | Default | Meaning                                                                                                                        |
| ---------------------------------- | ------ | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `NetworkConfigurationPriority`     | RW     | empty   | `SequenceList` of slots 0-9, in connection order, e.g. `1,0`; persisted; answers `RebootRequired` (B10 sequence)               |
| `NetworkProfileConnectionAttempts` | RW     | `3`     | Attempts on one slot before the next slot is tried (B10.FR.03); 1-100                                                          |
| `ActiveNetworkProfile`             | RO     | `-1`    | The slot the connection runs on; `-1` while it uses the station's own URL (a simulator choice: the spec has no value for that) |

- A write of `NetworkConfigurationPriority` is `Rejected` with reason
  `InvalidNetworkConf` when a slot holds no stored profile (B10.FR.02), when a
  slot is repeated or outside the `valuesList`, and the old list is kept. Slots
  are listed as the `valuesList` 0-9 (B09.FR.05).
- The list is read at every connect: the first connect, a Reset, an operator
  `connect` (B10.FR.04). A change made while connected takes effect then, not
  before (the profiles of B09 do not activate until a reboot).
- Each connection attempt uses the current slot's `ocppCsmsUrl`,
  `securityProfile` and `basicAuthPassword` (the station's own
  `AuthorizationKey` when the profile has none). After `NetworkProfileConnectionAttempts`
  failed attempts the next slot follows; after the last one the first is tried
  again and the retries never stop (B10.FR.08, B10.FR.09). The wait between
  attempts is still the [reconnect policy](../concepts/ocpp-versions-and-transports.md)
  (`RetryBackOff*`); a policy with a limited `maxAttempts` ends the retries.
- After a connection that opened is lost, the slot that connected is retried
  first (B10.FR.07).
- A slot is skipped, with a WARN log line, when it holds no profile (the
  simulator restarted), when its `ocppVersion` names another version than the
  station speaks (`OCPP20` / `OCPP201` for 2.0.1, `OCPP21` for 2.1; absent is
  fine), or when it would lower the `SecurityProfile` in force and
  `AllowSecurityProfileDowngrade` does not permit it (B09.FR.04 applies at
  activation too: no silent downgrade). With no usable slot the station
  connects to its own URL.
- A connection that opens through a slot sets `ActiveNetworkProfile` and the
  `SecurityProfile` value to the profile's, so a later `SetNetworkProfile` is
  checked against the profile in force. When the slot differs from the one
  connected before, the station sends a BootNotification even without a restart
  (B10.FR.10).

Not done: `messageTimeout`, `identity`, `apn` / `vpn` and `ocppInterface` of a
profile are stored but have no effect on the connection; the link state of a
modem, Ethernet or Wi-Fi interface does not select a slot; the profiles
are in memory only, so after a restart `NetworkConfigurationPriority` still
lists slots that are empty until the CSMS sets them again.

The dispatcher of 2.x inbound CALLs awaits a handler only when it returns a
promise. A synchronous handler still answers in the same tick, so a
CALLRESULT keeps its place before the CALLs its follow-up sends, such as
`GetBaseReport` → `NotifyReport`. A rejected promise is answered with an
`InternalError` CALLERROR, like a handler that throws. An answer that
settles after the connection changed is not sent: the CALL is reported as
unanswered (WARN log) and the handler's follow-up does not run.

As on 1.6, the store runs certificate operations one at a time: a query or
delete sent right after an install sees it. When no operation is pending,
`GetInstalledCertificateIds` and `DeleteCertificate` still answer in the
tick of their CALL.

### Certificate follow-ups (#537)

What became of each item of
[#537](https://github.com/shiv3/ocpp-cp-simulator/issues/537). Requirement
ids are the 2.0.1 and 2.1 Part 2 ones unless marked.

| Item                                                                   | Outcome                                                              | Requirement                                  |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------- |
| `GetCertificateStatus` and OCSP fixtures                               | Implemented                                                          | M06.FR.02/03/04/06/07/10                     |
| `Get15118EVCertificate`                                                | Implemented, as a control-plane relay                                | M01.FR.01, M02.FR.01; 2.1 M01.FR.06          |
| Rewrite `remainingContracts` into the EXI answer                       | Declined: no EXI codec                                               | 2.1 M01.FR.05                                |
| Indicate a failure to the EV                                           | Declined: no EV link                                                 | M01 / M02 error handling (no FR id)          |
| Renewed Charging Station certificate as the TLS client one             | Implemented: 2.x, security profile 3                                 | A02.FR.08; 2.1 A02.FR.28, A02.FR.10          |
| `DiscardedRenewedClientCertificate` security event                     | Implemented on 2.1                                                   | 2.1 A02.FR.29 (SHOULD)                       |
| V2G certificate as the TLS server one towards the EV                   | Declined: no EV link, no ISO 15118 stack                             | A00.FR.428, A00.FR.513                       |
| `V2G20Certificate` chains under `V2GCertificateChain`                  | Implemented on 2.1                                                   | M03.FR.05                                    |
| TriggerMessage `SignChargingStationCertificate`, `SignV2GCertificate`  | Implemented                                                          | F06.FR.04, A02.FR.02/03/13                   |
| TriggerMessage `SignV2G20Certificate`, `SignCombinedCertificate`       | Implemented on 2.1                                                   | F06.FR.08 (#553)                             |
| Resend SignCertificate with back-off                                   | Implemented                                                          | A02.FR.17-20                                 |
| 2.x `security_event_notification`                                      | Implemented                                                          | A04.FR.01                                    |
| Queue critical SecurityEventNotification while offline                 | Implemented on 1.6 (#734) and 2.x (critical events only, #552)       | A04.FR.02, Part 2 Appendices ch. 1           |
| `SecurityCtrlr.CertificateEntries`                                     | Implemented                                                          | variable; the limit of M05.FR.06             |
| `MaxCertificateChainSize`                                              | Implemented                                                          | A02.FR.16                                    |
| `serialNumber` without leading zeroes                                  | Implemented                                                          | `CertificateHashDataType.serialNumber` field |
| 1.6: keep the CSMS root the connection uses                            | Implemented                                                          | whitepaper M04.FR.06                         |
| Renew a certificate on expiry, on the station's own initiative (#1157) | Implemented on 2.x, opt-in ([below](#station-initiated-renewal-a03)) | A03.FR.02/03/17-19                           |

### Station-initiated renewal (A03)

2.0.1 and 2.1 A03 has the station start the update of a certificate that
"will expire in one month" (A03.FR.02) with a new key pair (A03.FR.02) and a
`SignCertificateRequest` carrying the `certificateType` (A03.FR.03). The
station never did that on its own: it only answered the CSMS's
TriggerMessage (A02). Since #1157 it can, **off by default**, so nothing
changes on the wire unless a scenario arms it:

- The `certQuirks` node ([Scenario format](scenario-format.md)) takes
  `renewBeforeExpirySeconds`. One month, the figure of A03.FR.02, is
  `2592000`. Unset or `0` leaves the behaviour as before. A `clear` node, the
  end of the run or `stop()` removes it with the other quirks.
- While the station is booted (accepted `BootNotification`), it looks at its
  stored `ChargingStationCertificate`, `V2GCertificate` and, on 2.1,
  `V2G20Certificate` once a minute, and once right after the boot. The
  certificate of a use is the leaf of its newest chain by start of validity
  (A02.FR.15). The check reads the charge point's clock, so a replayable run
  (`ChargePointSimulationOptions.clock`) drives it deterministically. It
  stops when the connection closes.
- A certificate that expires within the lead time, or already has, starts the
  A02.FR.02/03 sequence for that use: a new key pair and CSR, then
  `SignCertificate` with the matching `certificateType`. The rest is the
  existing machinery: the A02.FR.17-19 resend back-off, the A02.FR.06/07
  checks of the returned chain (an expired, not-yet-valid or wrongly keyed
  chain is `Rejected`, the old certificate stays, an
  `InvalidChargingStationCertificate` event is raised), and the A02.FR.08
  switch to the renewed client certificate on reconnect.
- **One renewal per certificate.** The leaf that was renewed is remembered
  until the station restarts, so a failed round is not retried every minute.
  A03.FR.19 ends the resends after `CertSigningRepeatTimes` "until it is
  requested by the CSMS via a TriggerMessageRequest", and the CSMS's trigger
  (A02) is how a failed renewal is retried. A use that already has a CSR
  awaiting its CertificateSigned is skipped.
- The renewed chain replaces the old one and has a later expiry, so the
  check goes quiet again. The private key stays in the store, as for A02.

Limits: the certificate given with `--tls-cert` is not in the store and is
not watched; the OCSP check of an expiring V2G certificate (M06) is the
existing weekly refresh, unrelated to this renewal; 1.6 has no such rule in
the station-side requirements of the Security Whitepaper that the simulator
implements, so the quirk does nothing there. The runtime TLS trust handling
(`--tls-ca`, installed roots) is not touched.

### Persistence

With [state persistence](state-persistence.md) on, trust anchors and signed
chains survive a restart (`certificates` table, schema v18, written through
the store's `CertificateRepository`, #878). Pending CSRs do
not: the key pair behind a CSR is gone after a restart, and neither does the
A02.FR.17 resend back-off; a CSMS gets a new CSR through `TriggerMessage`.
The private key of an accepted chain is gone too, so a profile-3 station
presents `--tls-cert` / `--tls-key` again after a restart
([Renewed client certificate](#renewed-client-certificate)).
Cached OCSP responses do not either: every accepted boot asks again
(M06.FR.06).
`cp.delete` and `state.reset` remove the rows. A trust anchor whose row the
database refuses is not installed (`InstallCertificate` answers `Failed`).
A signed chain whose row is refused is logged and kept in memory only:
`CertificateSigned` has no status for a station-side failure. A delete the
database refuses is logged too: the certificate is removed in memory only
and comes back after a restart.
