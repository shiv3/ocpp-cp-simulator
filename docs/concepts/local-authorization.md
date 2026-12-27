---
title: Local authorization
type: concept
summary: How a charge point decides a local transaction start — Local Authorization List first, then the Authorization Cache, then Authorize.req online or the offline rules (`LocalPreAuthorize`, `LocalAuthorizeOffline`, `AllowOfflineTxForUnknownId`) — what the persisted cache stores, how CSMS answers fill it, how ClearCache empties it, the OCPP 2.x device-model mapping, and the control-plane seam that reads, seeds and clears it.
sources:
  - packages/core/src/cp/domain/auth/LocalAuthorizationResolver.ts
  - packages/core/src/cp/domain/auth/AuthorizationCache.ts
  - packages/core/src/cp/infrastructure/persistence/SqliteAuthorizationCacheRepository.ts (`authorization_cache` table, issue #878)
  - packages/core/src/cp/domain/auth/StationAuthorization.ts
  - packages/core/src/cp/domain/auth/LocalAuthList.ts
  - packages/core/src/cp/domain/charge-point/ChargePoint.ts (authorizeAndWait delegate, startTransaction)
  - packages/core/src/cp/domain/charge-point/AuthorizationFlow.ts (authorizeAndWait, recordAuthorizationResult)
  - packages/core/src/cp/domain/charge-point/ChargePointSetup.ts (createStationAuthorization)
  - packages/core/src/cp/infrastructure/transport/handlers/callresult/TransactionResultHandlers.ts
  - packages/core/src/cp/infrastructure/transport/handlers/call/OtherCallHandlers.ts (ClearCacheHandler)
  - packages/core/src/cp/infrastructure/transport/v201/deviceModelMap.ts
  - packages/core/src/cp/infrastructure/transport/v201/authorizationCacheV201.ts
  - packages/core/src/cp/infrastructure/transport/v201/coreControlV201.ts (handleClearCacheV201)
  - packages/core/src/cp/domain/auth/AuthorizationCacheSeed.ts
  - packages/contracts/src/methods/cpCommandMethods.ts (get/seed/clear_auth_cache)
  - packages/contracts/src/idTokenKey.ts
  - "issue #181"
  - "issue #452"
related:
  - state-persistence.md
  - charging-sessions.md
  - ../sources/cert16-templates-readme.md
  - ../entities/cli.md
  - control-plane.md
  - ../entities/mcp-endpoint.md
  - operational-timeline.md
updated: 2026-12-24
---

# Local authorization

A local transaction start — one the charge point initiates itself, not a
RemoteStartTransaction — is authorized before it begins (#181). Since #452
the charge point first looks the identifier up in its **Local Authorization
List** and its **Authorization Cache**, and decides alone when OCPP lets it:
online with `LocalPreAuthorize`, and always when offline. Otherwise it sends
`Authorize.req` and waits for the answer, as before. The rules follow OCPP
1.6 Part 2 §3.5 and 2.0.1 Part 2 C10–C15.

The whole gate sits behind the simulator's custom key
`AuthorizeBeforeLocalStart` (default `true`). With `false`, a local start
neither sends Authorize.req nor consults the list or the cache, offline
included — the pre-#181 wire. A RemoteStart-triggered start skips the gate
too: a remote start is authorized the same way (list, cache, then
`Authorize.req`, starting only on `Accepted`) only when the writable
`AuthorizeRemoteTxRequests` (2.x `AuthCtrlr.AuthorizeRemoteStart`, default
`false`) is true — 1.6 §5.11, 2.x F01 (#762, #921); see
[default behaviors](../entities/default-behaviors.md).

The accessibility of that key is the station's choice (1.6 §9.1.3, 2.0.1 Part 2
§2.3.4). The simulator custom key `AuthorizeRemoteTxRequestsReadOnly`
(boolean, default `false` = read-write, #922) makes it read-only: a
`ChangeConfiguration` is `Rejected`, a `SetVariables` is `Rejected` with reason
code `ReadOnly`, and `GetConfiguration` / `GetBaseReport` / the operator's key
list report it read-only. It applies at once, without a reboot. The operator
(`set_config_key`, CLI, a scenario `configSet`) can still write the value of
the read-only key, so a read-only `true` station is reachable: set the value
first or later, the CSMS cannot change it. The custom key is itself read-only
for the CSMS (#922): on 1.6 a `ChangeConfiguration` of it is `Rejected` and
`GetConfiguration` lists it with `readonly: true`, so a CSMS cannot flip it
back; only the operator path (`set_config_key` on 1.6 and 2.x, a scenario
`configSet`, a persisted override) writes it. On 2.x it is not a Device Model
variable (like `AuthorizeBeforeLocalStart`), so a CSMS cannot see or set it;
on 2.x it is set by a scenario `configSet` or a persisted override, not by
`SetVariables`.

## Configuration keys

| Key                                 | Default | Effect                                                                                                            |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `AuthorizationCacheEnabled`         | `false` | Consult and fill the Authorization Cache (1.6 §9.1.2)                                                             |
| `LocalAuthListEnabled`              | `true`  | Consult the Local Authorization List                                                                              |
| `LocalPreAuthorize`                 | `false` | Online: start for a valid local entry without Authorize.req (§9.1.13)                                             |
| `LocalAuthorizeOffline`             | `true`  | Offline: start for a valid local entry (§9.1.12)                                                                  |
| `AllowOfflineTxForUnknownId`        | `false` | Offline: start for an identifier neither the list nor the cache knows (§3.5.4)                                    |
| `AuthorizeBeforeLocalStart`         | `true`  | Simulator key: run this gate at all (#181)                                                                        |
| `AuthorizeRemoteTxRequestsReadOnly` | `false` | Simulator key: make `AuthorizeRemoteTxRequests` read-only for the CSMS (#922) (the key is read-only for the CSMS) |
| `StopTransactionOnInvalidId`        | `true`  | Unchanged by #452: what a non-Accepted StartTransaction.conf does to a running session                            |

## Decision

The charge point is **online** while its WebSocket is open. A SOAP charge
point has no connection state and always counts as online.

The deciding entry is the Local Authorization List entry when there is one,
otherwise the cache entry: the list has priority for the same identifier
(1.6 §3.5.3, C13.FR.01, C14.FR.01). An entry is **valid** when its status
is `Accepted` and its expiry date has not passed. An `Accepted` entry past
its expiry date counts as `Expired` (1.6 §3.5.1 and §3.5.4, C10.FR.10).

| Situation               | Online                                                 | Offline                                                        |
| ----------------------- | ------------------------------------------------------ | -------------------------------------------------------------- |
| Valid entry             | `LocalPreAuthorize`: start at once; else Authorize.req | `LocalAuthorizeOffline`: start; else treated as unknown        |
| Entry that is not valid | Authorize.req (§3.5.1, C10.FR.03, C14.FR.03)           | Refused with the entry's status (§3.5.4 MUST)                  |
| No entry                | Authorize.req (§4.1 SHALL)                             | `AllowOfflineTxForUnknownId`: start; else refused as `Invalid` |

- A refused start emits `authorizeDenied` and returns
  `{ started: false, denialStatus }`, like a refusal from Authorize.conf.
  Unlike one, a local refusal does not reach the operational timeline (see
  [Limits](#limits)).
- An offline decision is immediate: no Authorize.req, no wait.
- Online, while waiting for Authorize.conf: a disconnect hands the decision
  to the offline column. A timeout with the socket still open falls back
  to what the station knows: an entry that is not valid refuses the start
  with its status (`authorizeDenied`); a valid entry or no entry resolves
  `Accepted` (warn-and-proceed, #181). A timeout after the socket closed
  uses the offline column. Under the default configuration (cache
  disabled, empty list) a timeout therefore still resolves `Accepted`.
- `LocalAuthorizeOffline=false` only stops a valid entry from authorizing.
  An entry that is not valid is still refused; it never becomes "unknown".

**Energy of a start while offline (#1693).** On OCPP-J 1.6 a transaction that
starts online waits in `Preparing` for its StartTransaction.conf. Offline that
answer comes only after the outage, so the connector goes to `Charging` at once
(`SuspendedEV` for an EV that is not ready): the queued MeterValues carry the
energy of the outage. The same holds for a transaction whose conf was still
missing when the connection was lost. The conf is applied when it comes: a
refused id is handled as `StopTransactionOnInvalidId` and
`MaxEnergyOnInvalidId` say. Only an authorized id charges. With
`AuthorizeBeforeLocalStart=false` nobody asked, so the offline column decides
about the energy: an id it refuses waits in `Preparing` for the conf. 2.x did
not wait before either. While the connection is open but the BootNotification
is not accepted yet, the station still waits.

**Behaviour change in #452.** Before, an offline local start waited 10 s for
an Authorize.conf that could not come, then started anyway. Now, under the
default configuration, an offline start with an identifier that is in
neither the list nor the cache is **refused** at once. Set
`AllowOfflineTxForUnknownId=true` to accept it as before. The auto-traffic
runner, which calls the same authorization, is refused offline the same
way. Online with the cache disabled, the wire is unchanged: Authorize.req,
Authorize.conf, then StartTransaction.req.

Two more changes against the previous release, both from the review of
#452. The Local Authorization List is enabled by default, so a charge
point whose CSMS pushed a `Blocked` (or otherwise not valid) entry now
refuses that identifier when Authorize.conf does not come in time online,
where it used to start. And identifiers are case insensitive: SendLocalList
entries that differ only by case become one entry, and a differential
update removing `abc` removes `ABC`.

## LocalListConflict (OCPP 1.6)

1.6 §3.5.2: when the validity the CSMS reports contradicts the Local Authorization List, the charge point informs the CSMS with a `StatusNotification` for connector `0` and `errorCode` `LocalListConflict` (#744). Every CSMS verdict that reaches `recordAuthorizationResult` is compared with the list entry of the same `idTag`: the `idTagInfo.status` of `Authorize.conf`, `StartTransaction.conf` and the optional one of `StopTransaction.conf`. The notification carries the current connector-0 status. No notification is sent when the two statuses agree, when the `idTag` is not in the list, or while `LocalAuthListEnabled` is false. An `Accepted` entry past its `expiryDate` counts as `Expired` (§3.5.4). The list stays the authority: the verdict is not cached for a listed identifier (§3.5.3) and the list changes only with the next `SendLocalList`. 2.x has no such message, so nothing is sent there.

## Authorization Cache

One entry per identifier: the status as received (valid and NOT-valid alike,
1.6 §3.5.1, C10.FR.01), the optional expiry date and parent id
(`idTagInfo.expiryDate` / `parentIdTag`), the insertion time and the last
update time.

- **Filled from CSMS answers.** With `AuthorizationCacheEnabled=true`,
  each 1.6 Authorize.conf, StartTransaction.conf and StopTransaction.conf
  carrying an `idTagInfo` inserts or updates the entry of the request's
  idTag (§3.5.1, §4.1); on 2.x, see [OCPP 2.x](#ocpp-2x). A local decision never writes it, so an identifier
  accepted offline as unknown is not cached (C15.FR.01) — the
  StartTransaction.conf that follows the reconnect does cache it. The only
  other writer is the test seam
  [`seed_auth_cache`](#control-plane-seam), which writes whatever the
  switch says.
- **No CSMS answer for a listed identifier.** A CSMS answer for an
  identifier present in the Local Authorization List is not added to the
  cache (§3.5.3). The seed does not check the list.
- **No 2.x `Central` token.** The `idTokenInfo` for an `IdToken` of type
  `Central` (a payment terminal, a remote start) is never stored in the
  cache, whatever message carries it (2.0.1 C03.FR.02, C05.FR.02). The
  group it names is still remembered for reservations and the master pass.
- **Case-insensitive identifiers.** An idTag / idToken is case insensitive
  (1.6 Part 2 §7.28 IdToken, CiString20Type; 2.0.1 and 2.1
  `IdTokenType.idToken`). The cache, its `authorization_cache` rows and
  the Local Authorization List all look an identifier up with ASCII
  letters folded, so `ABC` and `abc` are one entry, kept under the
  spelling last received; a restore folds rows spelt differently, keeping
  the newest. The list exclusion and the list-over-cache precedence apply
  across spellings too.
- **Capacity.** At 1,000 entries, a new identifier evicts the oldest entry
  that is not valid, else the oldest valid one (1.6 §3.5.1, C10.FR.07).
- **Persistence.** With `--state-db` (and in the browser), the cache lives in
  the [`authorization_cache`](state-persistence.md#tables) table and
  survives a restart (1.6 §3.5.1 with errata v4.0 §3.4, C10.FR.02).
  `state.reset` and `cp.delete` remove it like every per-charge-point table.
- **ClearCache (1.6).** A 1.6 ClearCache.req (WebSocket or SOAP) empties the cache
  and answers `Accepted`, also while the cache is disabled; `Rejected` only
  if the stored copy could not be cleared (§5.4). Errata v4.0 §3.23
  (`Rejected` when no cache is implemented) does not apply: the simulator
  implements one, which the presence of `AuthorizationCacheEnabled` reports
  (§9.1.2). 2.x answers differently: see [OCPP 2.x](#ocpp-2x).

The Local Authorization List keeps each entry's `expiryDate` and
`parentIdTag` when SendLocalList carries them, because the offline rules
need the expiry. On 2.x these are the entry's `cacheExpiryDateTime` and
`groupIdToken.idToken`, and the status is kept as sent (`NoCredit`,
`NotAtThisTime` and the other 2.x values included, D01.FR.15/16): an
expired entry is refused offline as `Expired` (C13.FR.05/06), and its group
is the one reservations match (H03.FR.04/07). The list is persisted with its version (D3 of the
[station core plan](../analyses/station-core.md)): with `--state-db` (and in the
browser) it lives in the [`local_auth_list`](state-persistence.md#tables) table
and survives a restart, and `GetLocalListVersion` then answers the version the
CSMS last sent. `state.reset` and `cp.delete` remove it like every
per-charge-point table. Without a database it lives in memory only.

## OCPP 2.x

OCPP 2.0.1 and 2.1 charge points run the same decision on the same store.
Get/SetVariables and GetBaseReport reach the keys through the [device model registry](../entities/device-model.md)
(2.0.1 Part 2, referenced components §2.3–§2.4):

| Component.Variable                          | Store key                    |
| ------------------------------------------- | ---------------------------- |
| `AuthCacheCtrlr.Enabled`                    | `AuthorizationCacheEnabled`  |
| `AuthCacheCtrlr.LifeTime`                   | `AuthCacheLifeTime`          |
| `AuthCtrlr.LocalPreAuthorize`               | `LocalPreAuthorize`          |
| `AuthCtrlr.LocalAuthorizeOffline`           | `LocalAuthorizeOffline`      |
| `AuthCtrlr.OfflineTxForUnknownIdEnabled`    | `AllowOfflineTxForUnknownId` |
| `AuthCtrlr.MasterPassGroupId`               | `MasterPassGroupId`          |
| `LocalAuthListCtrlr.Enabled`                | `LocalAuthListEnabled`       |
| `LocalAuthListCtrlr.SupportsExpiryDateTime` | constant `true` (read-only)  |

- `GetLocalListVersion` answers `versionNumber: 0` ("no Local Authorization
  List") when `LocalAuthListCtrlr.Enabled` is not true (D02.FR.03) and when
  the CSMS has sent no update yet (D02.FR.02), otherwise the version of the
  last `SendLocalList` (D02.FR.01) (#695). OCPP 1.6 answers `-1` for a
  disabled list (§5.10).
- A Full `SendLocalList` with `versionNumber` 0 or less is `Failed` and
  leaves the list alone (D01.FR.18: 0 is the "no list" answer of
  GetLocalListVersion), and so is any `SendLocalList` whose payload is
  longer than `LocalAuthListCtrlr.BytesPerMessage` (D01.FR.11). On 1.6,
  where GetLocalListVersion answers 0 for an empty list and -1 for no
  support (§5.10, errata 3.52), a Full list under a negative `listVersion`,
  or with entries under version 0, is `Failed`; an empty Full list under 0
  is accepted. A Differential update under such a version is
  `VersionMismatch`, as before (D01.FR.19, §6.42).
- `AuthCacheLifeTime` exists on 2.x charge points only, so a 1.6
  GetConfiguration lists the same keys as before. It counts seconds from an
  entry's last CSMS update (see [Limits](#limits)); `0`, the default, means no lifetime, and
  a negative value is `Rejected`. An entry past its lifetime is treated as
  absent from the cache.
- `AuthCacheCtrlr.Policy`, `Storage` and `Available` (all "Required: no")
  are not mapped. Because `AuthCacheCtrlr` is now a known component, they
  answer `UnknownVariable` instead of `UnknownComponent`.
- **Filling the cache.** The `idTokenInfo` of an AuthorizeResponse and of a
  TransactionEventResponse updates the entry of the request's `idToken`
  (C10.FR.04, C10.FR.05), whatever the status, `groupIdToken` as parent id.
  `cacheExpiryDateTime` becomes the entry's own expiry and overrides
  `LifeTime` (C10.FR.13); without it, `LifeTime` applies. A missing or empty
  idToken, a `NoAuthorization` one, and the `Invalid` the station makes up
  when Authorize gets a CALLERROR are never cached.
- **ClearCache (C11).** With `AuthCacheCtrlr.Enabled=true` the cache is
  cleared and the answer is `Accepted` (C11.FR.03), or `Rejected` if
  clearing failed (C11.FR.05). With `Enabled=false` the answer is
  `Rejected` and the content is kept (C11.FR.04; the AuthCacheEnabled note
  says switching the cache off does not alter its content). This differs on
  purpose from 1.6, which clears and answers `Accepted` either way.

**Behaviour change in #452 (2.x wire).** Under the default configuration
(cache disabled), ClearCache now answers `Rejected` instead of `Accepted`.
GetBaseReport lists the five new variables.

### CustomerInformation

A 2.x `CustomerInformation` (N09 / N10, #602) names a customer by `idToken` and / or `customerIdentifier` (both matched like any identifier, case insensitively). Without `idToken`, `customerIdentifier` and `customerCertificate` the answer is `Invalid` (reason code `MissingParam`); with `report` and `clear` both false it is `Rejected` (`NoAction`); otherwise `Accepted`. Once the answer settled, `report` sends the Authorization Cache entry, the Local Authorization List entry and the running transactions of the customer in `NotifyCustomerInformation` (`seqNo` from 0, `tbc` on every part but the last, parts of at most 512 characters, the report taken before a `clear`), and `clear` removes the matching Authorization Cache entries, whatever `AuthorizationCacheEnabled` says. A `clear` alone sends no `NotifyCustomerInformation`. The Local Authorization List belongs to the CSMS and is never cleared, and a `customerCertificate` alone matches nothing: the simulator keeps no per-certificate customer data.

## Control-plane seam

Three CP command methods — `get_auth_cache`, `seed_auth_cache` and
`clear_auth_cache` — let a test or a campaign read, prepare and empty the
cache without the database; their params and results are in the
[control plane](control-plane.md#cp-command-methods) table, and the MCP tools
`auth_cache_get`, `auth_cache_seed` and `auth_cache_clear` wrap them
([MCP endpoint](../entities/mcp-endpoint.md)). None sends anything to the
CSMS, and seed and clear act whatever the cache switch says.

`seed_auth_cache` takes `entries`, an array, never a record keyed by
identifier. `idToken` and `parentId` are at most as long as the charge
point's OCPP version allows: 20 characters on 1.2, 1.5 and 1.6 (IdToken,
CiString20Type), 36 on 2.0.1 and 255 on 2.1 (`IdTokenType.idToken`); the
method schema admits up to 255 and the charge point refuses anything
longer than its own bound. `expiresAt` is an ISO 8601 date-time with `Z`
or an offset (`2026`, `0` or `soon 1` are refused). At most 1,000 entries,
each `idToken` once, compared case-insensitively. A seeded identifier that is
also in the Local Authorization List is stored, but the list still decides
for it (C13.FR.01). One invalid entry refuses the
whole seed with `invalid_params`, and nothing is written. Entries read back
with ISO `expiresAt`, `insertedAt` and `updatedAt`.

## Limits

- No `StatusNotification` with `LocalListConflict` (§3.5.2) is sent when a
  CSMS answer contradicts the Local Authorization List.
- A Master Pass group (`AuthCtrlr.MasterPassGroupId`) refuses a
  `RequestStartTransaction` whose `groupIdToken` is that group (C16.FR.03,
  #598), and a local start of a token whose group the station knows to be
  it: from the Authorize answer, the Local Authorization List or the
  Authorization Cache (C12.FR.09). No transaction starts. The station has
  no Master Pass UI, so the token stops every ongoing transaction
  (C16.FR.02): each ends with `stoppedReason` `MasterPass` (C16.FR.08) and
  `triggerReason` `StopAuthorized`; with a `TxStopPoint` without
  `Authorized` the authorization ends and the transaction ends at its stop
  point (E06). The token is presented with a local `start_transaction` on
  any connector; on a connector whose transaction runs the station sends
  Authorize for it only while `MasterPassGroupId` is set, and any other
  answer leaves the transaction alone. The selection UI of C16.FR.01 is not
  modelled. There is no `AuthCacheCtrlr.DisablePostAuthorize`.
- `AuthCacheCtrlr.LifeTime` runs from the entry's last update by the CSMS,
  as 2.1 C10.FR.10 has it ("since idTokenInfo was last updated"). 2.0.1
  has no such requirement: its §2.4.3 / C10.FR.08 count the lifetime
  "since it is last used", so on 2.0.1 a local accept from the cache does
  not restart it, a deviation.
- The cache keys on the identifier string only. It keeps the status, the
  expiry and the parent id, and drops `IdTokenType.type`, `evseId` and
  the other `idTokenInfo` fields that 2.1 C10.FR.14 asks to store.
- The local list always honours its entries' expiry dates
  (`localListChecksExpiry` is fixed to `true` in `ChargePointSetup.ts`), so
  2.x publishes `LocalAuthListCtrlr.SupportsExpiryDateTime` as a read-only
  `true` (Part 2 2.5.8, C13.FR.05/06); it cannot be switched off.
- A local or offline refusal, a timeout fallback included, emits
  `authorizeDenied` only. The
  [operational timeline](operational-timeline.md) listens to
  `authorizeResult`, which only Authorize.conf (or a CALLERROR on
  Authorize) produces, so local refusals do not appear in the timeline.
- No built-in scenario template drives a cached-authorization case (TC_007
  style); the seed method is the building block for one.
