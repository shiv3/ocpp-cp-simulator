---
title: Tariff and cost
type: concept
summary: OCPP 2.x block I on the station side — the tariff text (idTokenInfo.personalMessage, updatedPersonalMessage), the running cost (CostUpdated, TransactionEventResponse.totalCost) and the final cost the CSMS sent, kept per transaction and shown in the connector snapshot, the `tariff_cost` event and the charging session; no pricing engine.
sources:
  - packages/core/src/cp/domain/charge-point/TariffCostDisplay.ts
  - packages/contracts/src/tariffCost.ts
  - packages/core/src/cp/domain/charge-point/tariffCostKeys.ts
  - packages/core/src/cp/domain/device-model/variablesTariffCost.ts
  - packages/core/src/cp/infrastructure/transport/v201/csmsAcksV201.ts (CostUpdated)
  - packages/core/src/cp/infrastructure/transport/v201/callAnswersV201.ts (Authorize)
  - packages/core/src/cp/infrastructure/transport/v201/transactionMessagesV201.ts (TransactionEvent answers)
  - OCPP 2.0.1 Part 2, functional block I (I01-I06)
related:
  - charging-sessions.md
  - scenario-format.md
  - ../entities/cli.md
  - ../entities/device-model.md
  - control-plane.md
updated: 2026-12-24
---

# Tariff and cost

OCPP 2.0.1 and 2.1 let the CSMS give the driver human-readable tariff and
cost information (Part 2, functional block I). The station computes no
price: it shows what the CSMS sent. The simulator keeps that, per
transaction, so a tester can see which tariff text and which cost their
CSMS sent, and when. Nothing is added to the wire: the answers the station
sends are the ones it always sent.

## What is kept

| Field         | From                                                                                                                                   | Requirement          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `tariff`      | `idTokenInfo.personalMessage` of the AuthorizeResponse (`source: "Authorize"`) or of a TransactionEventResponse (`"TransactionEvent"`) | I01.FR.03            |
| `tariff`      | `updatedPersonalMessage` of a TransactionEventResponse (`"UpdatedPersonalMessage"`); the latest text wins                              | I06.FR.03            |
| `runningCost` | CostUpdatedRequest `totalCost` (`source: "CostUpdated"`)                                                                               | I02.FR.02, I02.FR.03 |
| `runningCost` | `totalCost` of the answer to a Started / Updated TransactionEvent (`"TransactionEvent"`)                                               | I02.FR.04            |
| `finalCost`   | `totalCost` of the answer to the Ended TransactionEvent; `stoppedOffline` when that event was queued offline (I03.FR.03)               | I03.FR.02-04         |

Each entry carries the instant the station received it (`at`). An Authorize
tariff is held for the token until a transaction of that token starts; an
Authorize answer without `personalMessage` withdraws it. A `totalCost` of
`0` is a free transaction (I03.FR.04), still a final cost.

CostUpdated is always answered with the empty CostUpdatedResponse
(I02.FR.02; the message has no status). One that names a transaction the
station does not know changes nothing and is reported (`change:
"unknownTransaction"`, warning in the log).

## Where to read it

- **Connector snapshot** — `tariffCost` on the connector of `cp.status`,
  `ctx.connector(id)` and the scenario `$from` root `connector`
  (`connector.tariffCost.finalCost.amount`). It shows the running
  transaction, or the one that ended last on the connector until the next
  one starts, so the final cost stays readable after the stop. Absent when
  the CSMS sent nothing (and on OCPP 1.6).
- **Event** — `tariff_cost` on the control plane
  ([events](../entities/cli.md#events)), one per change.
- **Charging session** — `tariffCost` on the
  [session](charging-sessions.md) record, final cost included.
- **Persistence** — the running transaction's view is stored with the
  transaction (`transaction_json`), the final one with the session
  (`session_json`). No migration.

## TariffCostCtrlr

Opt-in: a station whose `chargerCapabilities` carry `tariffCost`
(`{ "connectors": [], "tariffCost": { "currency": "EUR",
"tariffFallbackMessage": "…", "totalCostFallbackMessage": "…" } }`,
[control plane](control-plane.md)) publishes TariffCostCtrlr (Part 2 §2.10).
Without it only `Available[Tariff]` and `Available[Cost]` exist, as before,
and they are `false`; the others answer `UnknownVariable` and are not in
GetBaseReport.

| Variable                      | Store key                                 | Mutability | Value                                              |
| ----------------------------- | ----------------------------------------- | ---------- | -------------------------------------------------- |
| `Available[Tariff]`, `[Cost]` | `TariffCostCtrlrAvailableTariff`, `…Cost` | ReadOnly   | `true`; `false` on a station without the option    |
| `Enabled[Tariff]`, `[Cost]`   | `TariffEnabled`, `CostEnabled`            | ReadOnly   | `true` (§2.10.2 / §2.10.5 allow ReadOnly)          |
| `Currency`                    | `TariffCostCurrency`                      | ReadWrite  | ISO 4217 code; default `EUR` (the spec gives none) |
| `TariffFallbackMessage`       | `TariffFallbackMessage`                   | ReadWrite  | at most 255 characters; default empty              |
| `TotalCostFallbackMessage`    | `TotalCostFallbackMessage`                | ReadWrite  | at most 255 characters; default empty              |

The ReadWrite ones persist like any configuration key; a value outside the
limits is `Rejected`. With them the display also:

- shows `TariffFallbackMessage` as the tariff (`source:
"TariffFallbackMessage"`) of a transaction that starts without a
  driver-specific tariff, offline or because the Authorize answer had none
  (I04.FR.01); a `personalMessage` that arrives later replaces it;
- shows `TotalCostFallbackMessage` (`totalCostFallback`, change
  `totalCostFallback`) when a transaction ends while the station is offline
  (I05.FR.02);
- adds `currency` to the running and the final cost.

An empty message shows nothing.

## Templates

`tariff-running-cost-201` and `tariff-final-cost-201` (tag `tariff`, opt-in)
check a CSMS against I02.FR.01 and I03.FR.02 by reading `connector.tariffCost`
in a `switch`; see [Built-in scenario templates](../entities/scenario-templates.md#tariff-and-cost-templates-tariff-).

## Not built yet

- OCPP 2.1 local cost calculation and its tariff messages (SetDefaultTariff,
  ChangeTransactionTariff and related; still answered `NotSupported`,
  I07.FR.01, I11.FR.01), and the 2.1-only `updatedPersonalMessageExtra`.
