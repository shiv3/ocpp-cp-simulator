---
title: OCPP 2.x display messages
type: concept
summary: How a 2.0.1 / 2.1 station stores the messages a CSMS sets with SetDisplayMessage (priority, state, time window, transaction binding, content, display), answers GetDisplayMessages with NotifyDisplayMessages in parts, clears and replaces them, and removes them at their end time or when their transaction ends, with the O-use-case requirement ids.
sources:
  - packages/core/src/cp/domain/display/DisplayMessageStore.ts
  - packages/core/src/cp/domain/display/displayMessageCapabilities.ts
  - packages/core/src/cp/domain/device-model/variablesDisplayMessage.ts
  - packages/core/src/cp/infrastructure/transport/v201/displayMessagesV201.ts
  - packages/core/src/cp/infrastructure/transport/v201/reportParts.ts
  - apps/cli/src/service/cpStatus.ts
  - packages/core/src/cp/domain/persistence/DisplayMessageRepository.ts
  - packages/core/src/cp/infrastructure/persistence/SqliteDisplayMessageRepository.ts (`display_messages` table)
  - packages/contracts/src/events.ts
  - OCPP 2.0.1 Part 2 §O01–O06, §2.12; OCPP 2.1 Part 2 §O01–O06, §2.13
related:
  - ocpp-versions-and-transports.md
  - variable-monitoring.md
  - state-persistence.md
  - ../entities/device-model.md
updated: 2026-12-24
---

# OCPP 2.x display messages

An OCPP 2.0.1 or 2.1 station keeps the messages a CSMS configures with
`SetDisplayMessage` (functional block O). The simulator has no screen: it
stores the messages, answers for them, reports them, and knows which of them
would be on the display now. 1.6 has no such feature.

## Opt-in: `chargerCapabilities.displayMessages`

A station has a display only when its charger capabilities say so
(`"chargerCapabilities": {"connectors": [], "displayMessages": {}}` in the
`cp.create` parameters or a blueprint's `params`).
Without it the station behaves as a station without a display: `SetDisplayMessage`
is `Rejected`, `GetDisplayMessages` and `ClearDisplayMessage` answer `Unknown`,
`DisplayMessageCtrlr.Available` is `false` and the other variables of the
table below do not exist. Nothing is stored and nothing is reported.

## What a message is

A message is the request's `MessageInfoType`, kept whole: `id`, `priority`,
optional `state`, `startDateTime`, `endDateTime`, `transactionId`, `display`,
and the content (`message`, and on 2.1 up to four `messageExtra`). A
`NotifyDisplayMessages` reports it exactly as it was set.

## SetDisplayMessage

The checks run in this order; the first that fails gives the answer:

| Check                                                               | Answer                      | Requirement          |
| ------------------------------------------------------------------- | --------------------------- | -------------------- |
| the priority is not supported                                       | `NotSupportedPriority`      | O01.FR.01, O02.FR.03 |
| the state is not supported                                          | `NotSupportedState`         | O01.FR.02, O02.FR.04 |
| a content (`message` or a `messageExtra`) has an unsupported format | `NotSupportedMessageFormat` | O01.FR.03, O02.FR.05 |
| `transactionId` is not a transaction running on the station         | `UnknownTransaction`        | O02.FR.01            |
| `display` names a display the station does not have                 | `Rejected`                  | O01.FR.22            |
| the station would hold more than its maximum after this request     | `Rejected`                  | O01.FR.11, O02.FR.11 |
| otherwise                                                           | `Accepted`                  | O01, O02             |

The station supports every priority, format and state of its version (2.1
adds the `QRCODE` format and the `Suspended` and `Discharging` states), holds
at most 10 messages, and has one display: the component `Display` without
instance or EVSE. A message without `display` is for that display (O01.FR.20).

An accepted message replaces the stored one with the same id, all parameters
included (O06.FR.01); a replacement does not count against the maximum. An
accepted `AlwaysFront` message replaces the `AlwaysFront` message already
set, which is removed (O01.FR.16, O02.FR.18).

## DisplayMessageCtrlr variables

The variables other than `Available` exist only with the capability.

| Variable              | Value                                                                     |
| --------------------- | ------------------------------------------------------------------------- |
| `Available`           | `true`, ReadOnly (`false` without the capability)                         |
| `Enabled`             | `true`, ReadWrite; while `false` every `SetDisplayMessage` is `Rejected`  |
| `DisplayMessages`     | the number of stored messages; `maxLimit` 10, the most the station stores |
| `SupportedFormats`    | `ASCII,HTML,URI,UTF8` (2.1: and `QRCODE`), ReadOnly; read by every set    |
| `SupportedPriorities` | `AlwaysFront,InFront,NormalCycle`, ReadOnly; read by every set            |

The referenced name of `DisplayMessages` is `NumberOfDisplayMessages`
(2.0.1 Part 2 §2.12.3). 2.0.1 defines no `SupportedStates` variable although
O01.FR.02 refers to one: every state of the version is supported.

## Time window and transaction

- A message is displayed from its `startDateTime` on (O01.FR.06, O02.FR.06);
  before that it is stored and reported, not displayed.
- A message is removed once its `endDateTime` passed by the station clock
  (O01.FR.07, O02.FR.07), on time (a timer at the earliest end time) and in
  any case before the next answer that reads the store.
- A message bound to a transaction is removed when that transaction ends
  (O02.FR.02).

## GetDisplayMessages and NotifyDisplayMessages

`GetDisplayMessages` selects the messages that match every filter given
(`id` any of the listed ids, `priority`, `state`). With at least one match the
answer is `Accepted` (O03.FR.01, O04.FR.01), then the station sends the matches
in `NotifyDisplayMessages` parts of at most four messages, each with the
request's `requestId`, and `tbc` true on every part but the last
(O03.FR.02-05, O04.FR.03-06). With no match, or no message at all, the answer
is `Unknown` and nothing is sent (O03.FR.06, O04.FR.02, FR.07).

## ClearDisplayMessage

`Accepted` when a message with that id was stored, which is removed; `Unknown`
otherwise (O05.FR.01, FR.02).

## Persistence

With a state database (`--state-db`) the messages of a 2.x station survive a
restart (O01.FR.10, O02.FR.10): one row per message in the
`display_messages` table ([State persistence](state-persistence.md), schema
v40). A message whose `endDateTime` passed while the station was off is
dropped when it starts. A message bound to a transaction that did not come
back with the restart goes before the next `SetDisplayMessage`,
`GetDisplayMessages` or `ClearDisplayMessage` is answered (O02.FR.02).

## Seeing the messages

The `status` read of a charge point (and the snapshot the web console and the
registry events carry) has a `displayMessages` list on a station that stores
at least one message, absent otherwise: one entry per message by increasing
id, `{ "displayed": boolean, "message": <MessageInfoType as set> }`.
`displayed` is false before the message's `startDateTime`. The list is read
when the status is built; a change to the messages does not push a new
status by itself.

## Not simulated

- Language choice for an EV driver (O01.FR.08, FR.09): the simulated driver has
  no language preference.
- A `Display` component in the base report (O01.FR.21, a SHOULD).
- 2.1 `LanguageNotSupported` and `DisplayMessageCtrlr.Language`.
