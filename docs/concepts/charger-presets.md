---
title: Documented charger presets
type: concept
summary: Sample blueprints modelled on a vendor's public OCPP documentation, shipped as files under docs/examples/blueprints/ and loaded with `--blueprint`; every value cites a document by SHA-256, page and evidence type, enforced by a test.
sources:
  - docs/examples/blueprints/abb-terra-ac-22kw-socket-fw1.6.6.json
  - docs/examples/blueprints/abb-terra-ac-22kw-socket-fw1.6.6.sources.json
  - apps/cli/src/server/blueprintFiles.ts
  - apps/cli/src/server/__tests__/blueprintExamples.test.ts
  - packages/contracts/src/schemas/fleet.ts (blueprintSchema, blueprintSourceSchema)
  - packages/contracts/src/chargerCapabilities.ts (configurationSeedSchema)
  - packages/core/src/cp/domain/charge-point/configurationSeed.ts
  - packages/core/src/cp/domain/charge-point/wireFaults.ts
  - packages/core/src/cp/domain/charge-point/smartChargingPolicy.ts
  - packages/core/src/cp/domain/charge-point/bootPolicy.ts
  - "issue #331"
  - "issue #241"
related:
  - control-plane.md
  - ../entities/daemon.md
  - ../entities/cli.md
  - ../analyses/oecs-as-a-charger-model-source.md
  - fleet-templates.md
updated: 2026-12-28
---

# Documented charger presets

A **charger preset** is not a new concept: it is an ordinary
[blueprint](control-plane.md#blueprints) whose values are taken from a
charger vendor's **public** documentation, with a citation for every value.
Presets let a CSMS test suite run against charge points that report
realistic identity, connector count, power rating and — most usefully —
realistic _gaps_: an action the vendor does not implement is answered with
CALLERROR `NotImplemented` (OCPP-J 1.6 §4.2.3, through the
[capability profile](control-plane.md) of #618), and a `TriggerMessage` for a
target the vendor does not list is answered `NotImplemented` (OCPP 1.6
§5.17). A CSMS that only ever met a charge point implementing everything
never exercises those branches.

Presets are **sample files, not built-ins**. They live under
[`docs/examples/blueprints/`](../examples/blueprints/) and reach a daemon only
through [`--blueprint <file>`](../entities/daemon.md#starting-the-server); the five generic
built-ins (`ac-22kw` …) are unchanged. Keeping vendor-modelled data out of the
built-in catalogue keeps trademark, maintenance and accuracy risk in a
cited sample a user chooses to load, rather than in a product feature
(#331, #241).

## Using one

```sh
ocpp-cp-simulator --daemon \
  --blueprint docs/examples/blueprints/abb-terra-ac-22kw-socket-fw1.6.6.json
```

The preset then appears in `blueprint.list`, and
`cp.create_many { blueprintId: "abb-terra-ac-22kw-socket-fw1.6.6", wsUrl, count }`
or a [fleet template](fleet-templates.md) line instantiates it. Like every
`--blueprint` blueprint it is read-only: `blueprint.save` and
`blueprint.delete` refuse its id with `invalid_params`.

## Shipped presets

| File                                    | Modelled on                                                                                              | What it sets                                                                                                                                                                                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `abb-terra-ac-22kw-socket-fw1.6.6.json` | ABB "Terra AC wallbox OCPP 1.6 Implementation Overview" v1.8 (FW 1.6.6) and the Terra AC wallbox leaflet | OCPP 1.6J; 1 connector; 22 000 W cap on connector 1; `ReserveNow` / `CancelReservation` disabled; `TriggerMessage` limited to BootNotification, DiagnosticsStatusNotification, FirmwareStatusNotification, Heartbeat, MeterValues, StatusNotification |

The ABB preset deliberately sets **no `vendor` / `model`**: the documents do
not state the `chargePointVendor` / `chargePointModel` strings the charger
sends in BootNotification, and a preset never guesses identity. The charge
point reports the simulator's defaults until a source for the strings exists.

Everything the documents say that a blueprint cannot express is listed in
the preset's `source.unmapped`, with page. The configuration-key defaults
(`HeartbeatInterval` 120, `MeterValueSampleInterval` 30, read-only
`GetConfigurationMaxKeys` 20, the reported `SupportedFeatureProfiles`, …), the
unsupported optional keys and the vendor keys can now be expressed with
[`chargerCapabilities.configuration`](#seeded-configuration); the shipped ABB
preset still records them as unmapped until a cited mapping is added. Behaviour
such as "`HeartbeatInterval` below 10 is accepted but executed as 10" has no
field.

## Seeded configuration

`params.chargerCapabilities.configuration` (a blueprint's `params`, `cp.create`,
`cp.update`; `connectors` may be left out when there is no hardware cap) seeds
the station's **real** configuration store. It is not a replacement answer to
GetConfiguration: the store it seeds is the one ChangeConfiguration,
GetConfiguration, GetVariables, SetVariables, the operator's `cp.config_keys.*`
and every behaviour of the station read, so a seeded `MeterValueSampleInterval`
sets the sampling cadence and a seeded rule is enforced for every writer.

```json
{
  "chargerCapabilities": {
    "configuration": {
      "keys": [
        { "key": "HeartbeatInterval", "value": 120, "min": 10, "max": 3600 },
        { "key": "MeterValueSampleInterval", "value": 30 },
        {
          "key": "MeterValuesSampledData",
          "value": ["Energy.Active.Import.Register"],
          "allowed": [
            "Energy.Active.Import.Register",
            "Voltage",
            "Current.Import"
          ],
          "maxItems": 4
        },
        { "key": "ConnectionTimeOut", "value": 60, "readonly": true },
        { "key": "VendorMode", "value": "eco", "allowed": ["eco", "fast"] },
        { "key": "VendorSerial", "value": "A1", "readonly": true }
      ],
      "unsupported": ["LocalPreAuthorize"]
    }
  }
}
```

**A starting value of one key** (a station that starts locally without asking
the CSMS, say) is a seed entry, in a blueprint's `params` or in `cp.create`, and
nothing else is needed. The keys of the simulator itself are keys like any
other:

```json
{
  "chargerCapabilities": {
    "configuration": {
      "keys": [{ "key": "AuthorizeBeforeLocalStart", "value": false }]
    }
  }
}
```

The seed is the place for a start value. A behavior reads the configuration but
does not set it. A scenario's `configSet` node changes a key while the run goes
and puts it back when the run ends ([Scenario format](scenario-format.md)); its
`failIfRefused` option ends the run when the station refuses the write. A value
that is not valid for a built-in key, or a secret (`AuthorizationKey`,
`SecurityProfile`), is refused when the station is made, naming the key.

| Field               | Meaning                                                                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keys[].key`        | Key name (CiString50, case-sensitive). A built-in key, or a vendor-specific one (OCPP 1.6 only)                                                                                                             |
| `keys[].value`      | Starting value in the key's type: integer, string, boolean, or a list of strings for a CSL key. Optional for a built-in key (default kept), required for a vendor-specific one                              |
| `keys[].readonly`   | `true`: ChangeConfiguration answers `Rejected`, SetVariables `Rejected` with `reasonCode: "ReadOnly"`, GetConfiguration reports `readonly: true`. `false` makes a vendor key writable (the default for one) |
| `keys[].type`       | `integer`, `string`, `boolean` or `array`. Inferred from `value`; for a built-in key it must be the key's own type                                                                                          |
| `keys[].min`, `max` | Inclusive bounds of an integer key; outside them ChangeConfiguration answers `Rejected`                                                                                                                     |
| `keys[].allowed`    | The only values of a string key, or the only items of a list key (the measurands a station reports)                                                                                                         |
| `keys[].maxItems`   | Most items a list key accepts                                                                                                                                                                               |
| `unsupported[]`     | Keys the station does not have: GetConfiguration lists them under `unknownKey`, ChangeConfiguration answers `NotSupported`; on 2.x the variable behind the key answers `UnknownVariable`                    |

**Precedence**, lowest first, for the value of one key:

1. the built-in default;
2. the seed (`value`, `readonly`, `min`, `max`, `allowed`, `maxItems`);
3. a value the CSMS changed that `--state-db` kept: put back only while the
   seeded key is writable and the value still fits its rules, otherwise the
   seed value stands (so a changed blueprint is not overridden by a stale
   value that it now forbids);
4. the station options that name a key: `ws.pingIntervalSeconds`
   (`WebSocketPingInterval`), `cpoName`, and the security options. An option
   also beats the seed's `readonly` flag: the station sets the value, the CSMS
   still cannot change it (it is not persisted, so it holds on every start). An
   option the seed's `min`, `max` or `allowed` forbids, or whose key the seed
   lists as `unsupported`, is a contradiction and `cp.create` refuses it,
   naming the option and the key.

Command-line flags are options of the station, so they sit at level 4: a
`--ws-ping-interval` beats a seeded `WebSocketPingInterval`. Only after the
station is running do CSMS writes (ChangeConfiguration, SetVariables) and, on
OCPP 1.6, the interval of a BootNotification answer (§4.2) change a value
again. A seeded `HeartbeatInterval` therefore is the interval until the boot
answer replaces it (1.6) or, when that answer carries 0, the interval the 2.x
station heartbeats at.

**What is refused when the station is made** (`cp.create` fails, the CLI exits
1; nothing is ignored silently): a malformed block; a built-in key given
another `type`, a `value` of the wrong type or outside its own rules, a bound
wider than the key's own (a seed narrows, never widens); `readonly: false` on a
built-in read-only key (the simulator has no behaviour for a write, the #569
rule), and `readonly` on a key a
[switch key](local-authorization.md) governs (`AuthorizeRemoteTxRequests`: set
`AuthorizeRemoteTxRequestsReadOnly`); the keys the station options own
(`SecurityProfile`, `AuthorizationKey`, `ChargePointIdentity`, `OcppServer`),
which also cannot be `unsupported`; a key that belongs to a station feature that
is off or to the other OCPP version (enable the feature through its own
`chargerCapabilities` block instead; a key an enabled feature defines, such as
`TariffCostCurrency`, can be seeded, and the seed applies when the feature
defines it); `min` or `max` on a key that is not an integer, `allowed` on one
that is not a string or list, `maxItems` on one that is not a list (also when
the key's type comes from the built-in definition); an `unsupported` key that
`powerSharing.currentLimit.key` declares; a vendor-specific key without a value,
and any vendor-specific key on OCPP 2.x, which answers for Device Model
variables only. A name in `unsupported` that a feature of the station defines later (`TariffCostCurrency` with `tariffCost` on) stays unknown: the definition is dropped. A name in `unsupported` that the station never had is
accepted (it is unsupported either way). The checks that exist independently of
the seed still apply on top: a 1.6 interval is non-negative, a measurand list
names only 1.6 measurands and stays within its `...MaxLength` key.

## Scripted faults

`params.chargerCapabilities.faults` is an optional, strictly validated list of
faults the station applies at its transport edge, the declarative form of the
scenario [`rawFrame` and `stationReboot`](scenario-format.md#rawframe-and-stationreboot-notes)
nodes. It lives in the same `chargerCapabilities` JSON as `configuration`;
absent, nothing changes and no default wire frame differs. The list is
OCPP-J only (a SOAP station refuses it at creation) and works on 1.6J and 2.x
alike.

```json
"faults": [
  { "when": { "on": "reply:GetConfiguration" }, "do": "malformedJson" },
  { "when": { "on": "sent:BootNotification", "nth": 2 }, "do": "reboot", "afterMs": 500 },
  { "when": { "on": "sent:StatusNotification", "match": { "status": "Faulted" } }, "do": "silence", "forMs": 60000 },
  { "when": { "on": "dropped" }, "do": "noReconnect" }
]
```

| Field        | Meaning                                                                                                                                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `when.on`    | `reply:<Action>`: the station's answer (result or error) to that CSMS CALL. `sent:<Action>`: a CALL the station sends. `dropped`: the connection closed (not by `disconnect()` or on dispose)                                                                  |
| `when.nth`   | The n-th match fires, 1-based, default 1; each fault counts its own matches                                                                                                                                                                                    |
| `when.match` | Partial match on the payload of the frame (objects as a subset, arrays whole; a value can be a `{ "$match": ... }` matcher, the same operators as a behavior's `onCall.match`); `reply` and `sent` triggers only. A `reply` match reads the CALLRESULT payload |
| `every`      | Fire on every match from `nth` on, not once                                                                                                                                                                                                                    |
| `do`         | See below                                                                                                                                                                                                                                                      |
| `afterMs`    | `reboot`, `dropConnection`, `noReconnect`: delay of the effect on the station clock, default 0 (the frame that triggered it goes out first)                                                                                                                    |
| `forMs`      | `silence` (required, at least 1): how long no frame leaves. `delay` (required): how long the frame is held. `hold` (optional): release after this long. `dropConnection`: how long the station holds its reconnect back                                        |

| `do`                       | Effect                                                                                                                                                                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `malformedJson`            | The matching frame goes out as text that is not JSON (its closing bracket becomes a brace)                                                                                                                                                                                        |
| `truncateFrame`            | The matching frame goes out cut in half                                                                                                                                                                                                                                           |
| `silence`                  | The matching frame goes out, then no frame leaves for `forMs` (frames are lost on the wire; the station believes it wrote them)                                                                                                                                                   |
| `rewrite`                  | `set` (path: any JSON value) and `remove` (paths) edit the payload of the CALL or CALLRESULT on the wire; paths are dotted keys with `[i]`, e.g. `idTagInfo.status`, `meterValue[0].sampledValue[1].value`. The station's own state is not told: it believes it sent the original |
| `lose`                     | The frame is lost on the way. The station waits for the answer, times out and follows its own retry policy (a 1.6 station sends one CALL at a time, so later CALLs wait behind it)                                                                                                |
| `delay`                    | The frame leaves `forMs` later (on the station clock); the station's state proceeds as if it had gone out                                                                                                                                                                         |
| `duplicate`                | `copies` (default 1) more copies of the frame follow it, same message id                                                                                                                                                                                                          |
| `sendBefore` / `sendAfter` | `frame` (text or a JSON array) is written just before or just after the matching frame                                                                                                                                                                                            |
| `suppress`                 | A `sent` CALL is never written; the station gets `answer` (required, an object) as the CALLRESULT, as if the CSMS had answered, so a suppressed StartTransaction still gives the station its transaction id. Not for `reply` triggers (a reply the station never sends is `lose`) |
| `hold`                     | The frame is kept until a release (`release` of the `frameRule` node, or `forMs` on the rule); up to 100 frames can be held, and they go out in the order they were held. `forMs` must be at least 1; leave it out to hold until a release                                        |
| `reorder`                  | The frame is kept and goes out right behind the next frame the station sends that is not itself reordered (reordered frames keep their order among themselves)                                                                                                                    |
| `reboot`                   | A local reset: the connection closes, the station reconnects and boots again (the scenario `stationReboot` path)                                                                                                                                                                  |
| `dropConnection`           | The connection closes as after a network fault and the station reconnects by its reconnect policy, no earlier than `forMs` after the drop; not with `dropped`                                                                                                                     |
| `noReconnect`              | The connection closes (or stays closed) and is not reopened until something calls connect (a control-plane `cp.connect`); the reconnect policy does not run                                                                                                                       |

Frame faults (`malformedJson`, `truncateFrame`, `rewrite`, `lose`, `delay`,
`duplicate`, `sendBefore`, `sendAfter`) need a `reply` or `sent` trigger. The
list is tried in order: `rewrite` rules compose in list order, `lose` and
`delay` end the chain for that frame (the extra frames of earlier rules still
go out), `malformedJson` and `truncateFrame` act on the first fault that fires;
connection faults of the same event all run. Frames a rule writes itself pass
the rules once, unchanged, except that `silence` also holds back `delay`,
`duplicate` and `sendBefore`/`sendAfter` frames (nothing leaves during it). A
delayed or extra frame is bound to the connection it was due on: if that
connection closes first, the frame is lost with it and is not sent on the
reconnected one. A path in `set`/`remove` may not name `__proto__`,
`constructor` or `prototype`, and an array index is at most 1000; both are
refused when the station is made. Frame faults apply to OCPP-J only (1.6J, 2.0.1, 2.1). A fault
that fires inside the same frame as an earlier `silence` is not seen (a silent
station sends nothing, so it matches nothing).

**Refused when the station is made** (`cp.create` fails with `invalid_params`,
the message names `faults[i]` and the field): an entry that is not an object,
an unknown field, `when.on` that is not one of the three forms, `nth` below 1,
`match` on `dropped`, an unknown `do`, a frame fault on `dropped`, `silence`
without `forMs`, `afterMs` or `forMs` on an action that does not use it,
`dropConnection` on `dropped`, a delay above one day, a `hold` with `forMs` below 1, more than 100 entries,
and any list on a SOAP station.

Notes on the rules. On 1.6, a CALL kept by `reorder` or `hold` still counts as
in flight for the station's serial call queue, so the next CALL waits for its
answer (until the call timeout): such a frame can be overtaken only by a reply
or by a raw or extra frame (`rawFrame`, `sendBefore`, `sendAfter`). With
`every: true`, consecutive reordered frames do not swap: they go out in their
original order behind the next frame that is not reordered. A list that arms
rules at run time (the `frameRule` node) may not take the rules in force past
100 in total; `disarm` first. The k6 engine runs the wire rules of the `frameRule` node
(`scripts/verify/k6/smoke.ts` runs one on a real k6: a `duplicate` and a `delay` rule show at the CSMS), and `export-k6` exports such a scenario. `export-k6`
gives a station no `chargerCapabilities`, so `faults` as station setup is not
available in k6.

Not in this block yet: a slow or failing reconnect beyond `dropConnection`
`forMs`, a `boot` trigger, dropping a TLS handshake that carries no client
certificate, and a suffix on the connection URL. Scenarios keep `rawFrame` and
`stationReboot` for the imperative form.

## Smart charging policy

`params.chargerCapabilities.smartCharging` is an optional, strictly validated
block for what a station does with the charging profiles a CSMS sends, where
the standard leaves it free. Absent, every profile the 1.6 or 2.x validation
accepts today is accepted and applied as today, and no default wire frame
changes. It lives in the same `chargerCapabilities` JSON as `configuration`.

```json
"smartCharging": {
  "acceptStackLevels": { "min": 0, "max": 3 },
  "acceptPurposes": ["TxProfile", "TxDefaultProfile"],
  "acceptKinds": ["Absolute", "Relative"],
  "acceptRateUnits": ["A"],
  "applyLimit": "applied",
  "profilesLostOn": ["boot"]
}
```

| Field               | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `acceptStackLevels` | `{ min?, max? }`, inclusive. A profile outside is `Rejected`; on 2.x with `statusInfo.reasonCode` `InvalidStackLevel`                                                                                                                                                                                                                                                                                                                                                                                                         |
| `acceptPurposes`    | Purposes taken (`ChargePointMaxProfile`, `ChargingStationMaxProfile`, its 2.x name, `TxDefaultProfile`, `TxProfile`). Another is `Rejected` / `UnsupportedPurpose`                                                                                                                                                                                                                                                                                                                                                            |
| `acceptKinds`       | `Absolute`, `Recurring`, `Relative`. Another is `Rejected` / `UnsupportedKind`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `acceptRateUnits`   | `A`, `W`. Another is `Rejected` / `UnsupportedRateUnit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `applyLimit`        | `applied` (default) or `acceptedNotApplied`: the profile is stored and answered `Accepted`, but the limit never reaches the charging model (the connector does not suspend, the offered power is not capped)                                                                                                                                                                                                                                                                                                                  |
| `profilesLostOn`    | When the station silently forgets profiles: `boot` (every profile, on a reset or reboot of the station, and when power returns after a power loss), `connectionLoss` (the station-wide profiles, as soon as the connection is lost: the station draws its full rating until it is back; the default keeps them in force while offline, 1.6 §3.13.6 and K06.FR.01), `transactionEnd` (the `TxProfile` of the ended transaction, which every station here does already), `transactionEnd:all` (every profile of that connector) |

A request outside the matrix is answered by the real handler, so 1.6 gives
`Rejected` and nothing is stored; the other checks of the handler (the
`ChargeProfileMaxStackLevel` key, the allowed rate units key, the transaction
checks) still apply on top. The matrix is checked after the profile passed the
handler's own validation. The drop of `profilesLostOn` sends nothing: a later
`GetCompositeSchedule`, `ClearChargingProfile` (1.6) or `GetChargingProfiles`
(2.x) sees the store without them. A profile that a remote start carries
(`RemoteStartTransaction`, `RequestStartTransaction`) goes through the same
matrix: the start is `Rejected` (2.x with the reason code a `SetChargingProfile`
gives, for example `InvalidStackLevel`), nothing starts.

**Refused when the station is made** (`cp.create` fails with `invalid_params`):
an unknown field, `acceptStackLevels` with `min` above `max` or a negative
bound, an empty list, a value that is not one of the listed names, a value
listed twice, an unknown `applyLimit`.

Not in this block yet: shaping the applied limit (`currentStepsA`,
`wholeAmps`, `minCurrentA`, `maxCurrentA`), and dropping profiles that
`--state-db` restores when the process starts (they stay until the station
resets, reboots or loses power; a reset of the running station and a power
loss followed by power-on do drop them).

## Boot timing

`params.chargerCapabilities.boot` is an optional, strictly validated block for
when a station sends the BootNotification that follows a socket open. Absent,
the boot follows the open at once and no default wire frame changes. It lives
in the same `chargerCapabilities` JSON as `configuration`.

```json
"boot": { "mode": "normal", "delayMs": 5000 }
```

| Field     | Meaning                                                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`    | `normal` (default): the boot follows the open. `untilTrigger`: none is sent on its own, on any connection; the station waits for a CSMS `TriggerMessage(BootNotification)`, which it then answers and boots for |
| `delayMs` | Wait this long on the station clock (so on a simulated clock too) after the open, 0 to 3,600,000. Not with `untilTrigger`                                                                                       |

What is shaped is the automatic boot of an open: the first connect, a
reconnect that boots (those where the boot data changed, and every one with
`bootOnReconnect: "always"`), and the reconnect after a local reset. A
CSMS `Reset` (which boots straight), a firmware update and a `TriggerMessage`
send it as before, and the boot gate (B02 Pending and Rejected) is unchanged.
A close during the delay cancels nothing: when the delay ends and the station
is offline, the boot waits for the next open.

**Refused when the station is made** (`cp.create` fails with `invalid_params`):
an unknown field, a `mode` that is not one of the two, a `delayMs` that is not
an integer from 0 to 3,600,000, and `delayMs` with `untilTrigger`.

Not in this block yet: `statusFirst` (a StatusNotification before the
BootNotification would break the boot gate: §4.2 allows no other CALL before
the boot is Accepted, so it needs a decision on how the gate is bypassed),
`onReconnect` (the station option `bootOnReconnect` and, on 2.x, the
`BootOnReconnect` key already say it; seed the key with the
[configuration block](#seeded-configuration)), and `loop` (the
[scripted faults](#scripted-faults) say it as a `sent:` fault
with `silence` and `dropConnection`).

## Provenance: `source` and the sources file

A preset carries `schemaVersion: 1` and a `source` block
([`blueprintSourceSchema`](../../packages/contracts/src/schemas/fleet.ts)):

| Field            | Meaning                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `format`         | `manual` (written by hand from public documents) or `oecs` (reserved for the importer discussed in #331)      |
| `citations`      | Repository-relative path of the per-value sources file                                                        |
| `documents[]`    | `id`, `title`, `publisher`, `uri`, `revision`, **`sha256`** of the retrieved bytes (mandatory), `retrievedAt` |
| `unmapped[]`     | `what` the document says that the blueprint does not express, `documentId`, `locator` (page / section)        |
| `mapperRevision` | Importer revision (`oecs` only)                                                                               |

The **SHA-256 is the document's identity**; the URL is only where it was
fetched and can change under it ([OECS analysis, decision 5](../analyses/oecs-as-a-charger-model-source.md#decisions-after-review)).
The documents themselves are never committed and never stored in a blueprint.

Beside each preset `X.json` sits `X.sources.json`:

```json
{
  "blueprint": "X.json",
  "values": [
    {
      "pointer": "/params/connectors",
      "documentId": "…",
      "documentSha256": "…",
      "locator": "p.10 §3.2.1 NumberOfConnectors",
      "evidence": "documented",
      "note": "Default 1, read-only."
    }
  ]
}
```

`pointer` is a JSON Pointer into the preset. A **value** is a scalar or an
array of scalars (a list such as `disabledActions` is one documented value).
`evidence` is one of:

| Evidence           | Meaning                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `documented`       | The document states the value                                                                                                |
| `derived`          | Computed mechanically from a documented value (22 kW → 22000 W); the formula goes in `note`                                  |
| `simulatorDefault` | The document is silent; the simulator's default is kept                                                                      |
| `assumption`       | A judgement the document does not make; only under `/params/capabilityProfile/` and `/params/behaviorParams/`, with a `note` |

[`blueprintExamples.test.ts`](../../apps/cli/src/server/__tests__/blueprintExamples.test.ts)
runs over every file in `docs/examples/blueprints/` and fails unless the preset
loads through `--blueprint`, every value has **exactly one** sources entry (and
no entry points at a value the preset does not set), each entry names a listed
document with its SHA-256, a locator and a known evidence type, and the
description carries the disclaimer below.

## Sourcing rules

1. Values come only from documents the **vendor itself publishes**: data
   sheets, OCPP implementation or configuration guides, the vendor's web
   pages, the vendor's own public repositories. Reseller pages, re-hosted
   copies, third-party captures and data from other software are not sources.
2. Every value has a sources entry; `vendor`, `model` and configuration values
   never rest on `assumption`.
3. A typo in the document is neither copied nor silently fixed: the value is
   normalized to the OCPP identifier and the `note` records the original
   spelling.
4. The document revision (firmware version) is part of the preset id, because
   values change between firmware releases.
5. When a document contradicts itself, the item is left out of the preset and
   recorded in `unmapped`; the preset does not pick a side.
6. The original documents are not committed (no redistribution right); the
   sources file holds locators and short summaries only.

## Naming and disclaimer

A preset's id is vendor + product + variant + document firmware
(`abb-terra-ac-22kw-socket-fw1.6.6`), its name says "modelled on public …
docs", and its description starts with "Modelled on public documentation of
&lt;vendor&gt;" followed by:

> Not affiliated with or endorsed by &lt;vendor&gt;. Built only from
> &lt;vendor&gt;'s public documentation listed in source; not a certified or
> complete model of the product. Product names are trademarks of their owners.

The `chargePointVendor` / `chargePointModel` strings, where a preset sets
them, are the factual data the device sends on the wire and are used
descriptively because a CSMS test needs exactly those strings. No logos,
product images or figures from the documents are used. A vendor's request to
remove its preset is honoured by deleting the file; the id is not reused.

### Values read from the station

A `rewrite` `set` value may be a whole `{ "$from": ... }` read when the rule
fires: `station.connector.<n>.transactionId`, `.idTag`, `.meterWh` (the
register in Wh, as the station would report it) or `.status`, and
`station.now` on the station clock (the stepped clock included). `station.now`
takes `offsetSeconds` (within a week, negative = behind the clock), `format`
(`iso`, the default, or `noFraction`) and `utcOffset` (`"+09:00"`: local time
with that offset instead of `Z`). A value the station has nothing for (no
transaction, no such connector) becomes `null` on the wire; a reference to
anything else is refused when the station is made, and so is a `$from` with
other keys next to it (except the options of `station.now`). Paths and
indexes are checked in one place (`frameEdit.ts`) for every use of a path.

### Rules armed while the station runs

The station's own `faults` are in force from the start. A scenario adds rules
with the `frameRule` node ([scenario format](scenario-format.md)): `arm`
appends `rules` after those already in force, `release` lets the frames held by
the rule with that `id` go out, `disarm` takes the run's rules out early. Each
run owns what it armed: when it ends (finished, failed or stopped) its rules
are removed and the frames they held go out; the rules of another run on the
station and the station's own stay. Rules apply in the order they were armed.
A rule the station refuses fails the run; a SOAP station takes no rules. While
no rule is in force the socket carries no hook.
