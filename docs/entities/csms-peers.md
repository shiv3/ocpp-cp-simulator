---
title: CSMS peers (SteVe, gocpp, CitrineOS, others)
type: entity
summary: The central systems the simulator is regularly pointed at — SteVe for SOAP / security-profile / certification verification, gocpp for the multi-version e2e suite, CitrineOS as a second OCPP 2.0.1 peer — the URL / registration conventions for each, and the known-deviations ledger every peer keeps.
sources:
  - scripts/steve-verify/README.md
  - e2e/README.md
  - e2e/csms-peers/
  - README.md (SOAP and security-profile examples)
related:
  - ../concepts/ocpp-versions-and-transports.md
  - ../concepts/security-profiles.md
  - ../sources/steve-verify-readme.md
  - ../sources/e2e-readme.md
  - scenario-templates.md
updated: 2026-12-21
---

# CSMS peers

The simulator is the **charge point** side. Any OCPP CSMS works as the other
end; these are the ones the repository itself tests against.

## SteVe

[SteVe](https://github.com/steve-community/steve) — open-source OCPP 1.6
Central System (Java).

- **OCPP-J**: `ws://<host>:8080/steve/websocket/CentralSystemService/` — the
  URL used in the [security profile](../concepts/security-profiles.md) examples
  (Basic Auth with `AuthorizationKey`, `wss://` with `--tls-ca`, mutual TLS).
- **SOAP**: `http://<host>:8180/steve/services/CentralSystemService`. Register
  the charge box with protocol `ocpp1.2S`, `ocpp1.5S` or `ocpp1.6S`, status
  Accepted, and give the simulator a callback URL
  ([OCPP versions & transports](../concepts/ocpp-versions-and-transports.md#soap-versions-12-15-16s)).
- **Certification verification**: [`scripts/steve-verify`](../sources/steve-verify-readme.md)
  brings up a local SteVe in Docker, provisions charge boxes / tags / profiles,
  and drives all 47 [`cert16-*` templates](scenario-templates.md) through
  SteVe's REST API (`STEVE_DRIVER=api`, default) with a manager-UI fallback.
- **Known SteVe quirks** the simulator accommodates (the one that maps to a
  template is in the [ledger](#the-known-deviations-ledger),
  `e2e/csms-peers/steve/deviations.yaml`; the rest stays here): missing REST endpoints
  for reservations / charge-point provisioning / charging profiles
  (steve#2074, #2068, #2069, #2070 — see the capability probe in the
  steve-verify README) and the OCTT-style certificate behaviors captured by the
  `certQuirks` node's `octt` preset (steve#2093, see
  [Scenario format](../concepts/scenario-format.md#inboundpolicy-and-certificate-quirks-notes)).

## gocpp

[gocpp](https://github.com/shiv3/gocpp) — a Go OCPP library by the same author.
Its standalone CSMS, `cmd/gocpp-csms` (formerly this repo's `e2e/csms/`), is built
with `go install` at a version **pinned in a file**, never taken from a sibling
checkout:

- `e2e/gocpp-csms.version` — the pin of the [e2e suite](../sources/e2e-readme.md),
  which starts the binary in its legacy mode (`gocpp-csms --version 1.6|2.0.1|2.1`),
  runs the simulator as a real charge point over a real WebSocket against it and
  asserts on the CSMS frame log. The fixture also exposes `POST /command` so tests can
  issue CSMS-initiated calls, and `POST /behavior` / `POST /sequence` to switch its
  BootNotification answers, authorization mode and online state and to run commands
  in sequence (#623). The suite runs weekly in CI (#624).
- `e2e/suite/gocpp-csms.version` — a newer pin for the **`serve` mode** the suite
  self-test and the OCPP 2.0.1 peer job use (`e2e/suite/start-csms.sh`): free
  loopback ports, `/command` for the hooks, `--basic-auth-file`. `--id-token-statuses`
  gives the invalid, expired and blocked tokens of `e2e/suite/profile.yaml` their
  statuses (`e2e/suite/start-csms.sh` reads them from the profile), and DataTransfer
  is answered `UnknownVendorId`; so every template passes and
  `e2e/csms-peers/gocpp/deviations.yaml` is empty (until the pin of 2026-12-21 it listed six
  Authorize FAILs and two DataTransfer WARNs).

## CitrineOS

[CitrineOS](https://github.com/citrineos/citrineos-core) v2.1.0 (Apache-2.0,
TypeScript, PostgreSQL and RabbitMQ) is the **second OCPP 2.0.1 peer** (#1172): an
independent implementation, so a template cannot pass merely because the simulator
and the e2e CSMS share a mistake. The scheduled
[`E2E` workflow](../../.github/workflows/e2e.yml) job `ocpp201-peers` runs the
default `cert201-*` set through the [GitHub Action](github-action.md) against it and
against gocpp, and checks each report against that peer's ledger.

Everything is in `e2e/csms-peers/citrineos/`:

| File                 | Content                                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `compose.yaml`       | the server, PostGIS and RabbitMQ, each pinned by image digest; ports on `127.0.0.1` only; no UI; throwaway credentials |
| `seed.sql`/`seed.sh` | four tokens and reservation 999, seeded after the server has migrated the database                                     |
| `profile.yaml`       | the suite profile: the four token roles as hexadecimal tokens, and the hook that calls CitrineOS's REST API            |
| `deviations.yaml`    | the ledger                                                                                                             |

How the peer is wired, and why:

- **OCPP-J** is `ws://127.0.0.1:8081/<station id>`: plain WebSocket, no authentication,
  unknown stations are accepted and commissioned on their first BootNotification.
- **CSMS-initiated calls** have no "send this call" endpoint; each call has a REST
  path, `POST /ocpp/2.0.1/<group>/<action, first letter lower case>?identifier=<id>&tenantId=1`,
  with the OCPP request as the body (`evdriver` for the driver calls, `configuration`
  for Reset, TriggerMessage and DataTransfer). The API runs with
  `CITRINEOS_AUTH_MODE=localBypass` (no token; loopback only). The answer only says
  the Call was sent. The profile's one default hook does that with `wget`, as the
  image has no curl.
- **Tokens.** CitrineOS checks the format of an idToken by its type: an ISO14443 token
  must be 8 or 14 hexadecimal digits. The cert201 templates name their tokens by role
  (`csmsExpectations.tokens`: valid, invalid, expired, blocked), so the profile maps
  the roles to four hexadecimal tokens, and `seed.sql` stores the same four as
  ISO14443 with the status the role needs (an expired token is stored as status
  `Expired`: CitrineOS returns the stored status). No template or token type is
  changed.
- **EVSE 1.** `ReserveNow` stores the reservation first and looks up EVSE 1 in the
  station's device model; the simulator's StatusNotification does not create it, so
  without the row CitrineOS logs "Could not find evse with id 1" and sends nothing.
  The valid token needs no `concurrentTransaction` flag: the suite ends what a template
  leaves running (see [`suite run`](cli.md#suite-run)).
- **Reservation 999.** `cert201-cancel-reservation-rejected` cancels a reservation
  that does not exist; CitrineOS sends no CancelReservation for an id it does not
  hold, so the row is seeded.

Measured on 2026-12-21 (three runs of the job in a row from the branch of #1172,
runs 50820141273, 50821281394 and 50822268814, all green with the same outcomes):
start-up to a ready, seeded peer 35 to 39 s on a GitHub-hosted runner (image pulls
included), the cert201 set 2 min 52 s to 2 min 54 s, the whole job 4 min 19 s to
4 min 48 s. 24 of the 25 templates passed; `cert201-data-transfer` was the one deviation, until
the template accepted every status the specification allows (#1201): all 25 pass now
(run 50833929729, before the Accepted warning below) and the ledger of CitrineOS is empty:
it answers `Rejected`, which passes. A CSMS that answers `Accepted` for the made-up vendor id
gets a WARN (a warning-severity assertion; exit code 0): P02.FR.06 and 1.6 section 4.3 name
`UnknownVendorId` for it. The suite opens the next template's station right after closing the
previous one, with the same station id, and CitrineOS refuses the upgrade (HTTP 401,
"already connected") for the few tens of milliseconds it needs to process the close:
even with `close()` waiting for the close handshake, every one of the 24 reconnects
needed exactly one retry (2 attempts, about 112 ms), so the suite's retry stays
necessary for this peer. Each retry prints one stderr line and changes no verdict.

## The known-deviations ledger

Every peer keeps `e2e/csms-peers/<peer>/deviations.yaml`. It lists **only the
deviations**: every template that is not listed must PASS. One format for all peers:

```yaml
deviations:
  - template: cert201-data-transfer # a template id
    ocpp: "2.0.1" # 1.6, 2.0.1 or 2.1
    expected: FAIL # FAIL, WARN or SKIP (a PASS is not a deviation)
    reason: >- # what the peer does, and who is at fault
      ...
    link: https://example.test/issue # optional: the upstream issue
    assertions: [data-transfer-accepted] # optional, FAIL / WARN only: the ids that fail
```

`assertions` pins the deviation itself, not only the outcome: the template matches
the entry only when exactly these of its assertions fail (or are blocked). Without
it, any `FAIL` (or `WARN`) of the template matches, so a new failure of a listed
template, a simulator regression or another CSMS bug, stays hidden behind the old
one. An entry without `assertions` still works but is **deprecated**: `suite run
--deviations` and the script print a warning for it. A failure that no assertion
records (a timeout, a lost connection) cannot be pinned this way yet; such an
entry stays in the old form.

The ledger code ships in `packages/suite` (`deviations.ts`), so everyone can use the
same file: `suite run --deviations <file>` and the Action's `deviations` input turn a
listed outcome into `KNOWN` and fail only on anything new (see
[the CLI](cli.md#suite-run)). That check is per selected template. The repo script
`scripts/check-suite-deviations.ts <report> <deviations.yaml> <ocpp>` stays for the
peer jobs and checks a **full** run, where every template that is not listed must
PASS and a listed one must be in the report. `<report>` is the `suite run --json`
output, read as data (outcome, failing assertion ids, OCPP version). A JUnit file is
still accepted with a deprecation warning: its outcomes are inferred from the
elements present, and it carries no assertion ids, so an entry with `assertions`
fails the check against it. The peer jobs still pass the Action's `junit.xml`
until the Action writes the JSON report:

| Situation                                                           | Result                                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| a template that is not listed and does not PASS                     | the job fails                                                                    |
| a listed template with another outcome than the listed one          | the job fails                                                                    |
| a listed template whose failing assertions are not its `assertions` | the job fails                                                                    |
| a report of another OCPP version than `<ocpp>`                      | exit 2                                                                           |
| a listed template that is not in the report                         | the job fails                                                                    |
| an empty report                                                     | the job fails                                                                    |
| a listed deviation that now PASSES                                  | passes, with a warning annotation and a step summary line: **remove this entry** |
| malformed YAML, an unknown key, a wrong value                       | exit 2 (the file is the problem, not the peer)                                   |

The ledger is for deviations of the **peer**. A template that fails because of the
simulator is a bug to fix, not an entry. Do not weaken a template or use `--lenient`
to make a run green. If a deviation is an upstream bug, say so in `reason`.

- **Remove an entry** when the run says it now passes: delete it in the same change
  that notices it.
- **Add a peer**: put its start-up (a compose file, a seed, a profile with the hook
  for CSMS-initiated calls) and its `deviations.yaml` in `e2e/csms-peers/<peer>/`,
  add a row to the matrix of the `ocpp201-peers` job in `e2e.yml` (the profile, the
  station id and the start step), and run the job from the branch with
  `gh workflow run e2e.yml --ref <branch>`. List each deviation with its reason, and
  nothing else.
- gocpp's ledger is also what `action-test.yml` checks the cert sets against.
- `steve/deviations.yaml` is **documented, not measured**: no scheduled run checks it.

## Any other CSMS

- Point `--ws-url` (or `cp.create`'s `wsUrl`) at the CSMS OCPP-J endpoint;
  add `--basic-auth-user/pass`, `--header`, `--ws-subprotocol` as required by
  the peer. Use `wss://` whenever `--basic-auth-user/pass` (or a credential
  in `--header`) is configured — over `ws://` the credentials travel in
  cleartext; reserve `ws://` for unauthenticated local testing
  ([Security profiles](../concepts/security-profiles.md)).
- The Java [Testcontainers harness](../sources/testcontainers-java-readme.md)
  shows how a CSMS project can embed the simulator container in its own test
  suite.
- For a CSMS that behaves like a certification tool, the `cert16-octt-strictness-probe`
  template and strict mode surface compatibility warnings as failures.
