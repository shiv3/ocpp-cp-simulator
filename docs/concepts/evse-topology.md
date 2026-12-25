---
title: EVSEs with several connectors
type: concept
summary: The `topology` option that groups a charge point's connectors into EVSEs (a DC EVSE with CCS and CHAdeMO), how the flat connector ids relate to the EVSE and connector ids of OCPP 2.x, and what the station does with such an EVSE.
sources:
  - packages/core/src/cp/domain/topology/StationTopology.ts
  - packages/core/src/cp/domain/topology/stationTopologyConfig.ts
  - packages/contracts/src/stationTopology.ts
  - "issue #628"
related:
  - ocpp-versions-and-transports.md
  - control-plane.md
  - ../analyses/station-core.md
updated: 2026-12-24
---

# EVSEs with several connectors

By default every connector is an EVSE of its own. A charger where one EVSE has
two outlets of which one is in use at a time (CCS2 and CHAdeMO on one power
module) is described with `topology`
([#628](https://github.com/shiv3/ocpp-cp-simulator/issues/628)), an option of
`cp.create`, `cp.update`, a blueprint's `params`, and of a
program that builds the charge point (`ChargePointTransportOptions.topology`):

```json
{
  "cpId": "CP001",
  "connectors": 3,
  "topology": {
    "evses": [
      {
        "connectors": [
          { "connectorType": "cCCS2" },
          { "connectorType": "cG105" }
        ]
      },
      { "connectors": [{ "connectorType": "sType2" }] }
    ]
  }
}
```

`connectorType` is the OCPP 2.x type name (1 to 20 letters, digits or dashes),
optional. The topology must list exactly the connectors the charge point has
(`connectors`), at most 8 per EVSE; another one is refused.

## Ids

The connectors keep one flat id each, 1..N, counted across the list, EVSE by
EVSE. It is the `connectorId` of OCPP 1.6 and what the control plane, scenarios
and the stored rows use. OCPP 2.x names the same connector by its EVSE and its
place in it:

| Flat id (1.6, control plane) | 2.x `evseId` | 2.x `connectorId` |
| ---------------------------- | ------------ | ----------------- |
| 1                            | 1            | 1                 |
| 2                            | 1            | 2                 |
| 3                            | 2            | 1                 |

## One connector at a time

An EVSE serves one of its connectors at a time. A connector takes its EVSE
while a cable is in it, somebody is at it (`Preparing`), a transaction runs, or
the transaction has ended and the connector is not free yet (`Finishing`).
Meanwhile, on the other connectors of the EVSE:

| What is tried                                                  | Result                                                                                                         |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Plug in a cable                                                | Refused with an error that names `evseBusy`; the cable is not in                                               |
| Start a transaction                                            | Refused, `refusal: "evseBusy"`; also while a start waits on the other connector for its authorization          |
| `RemoteStartTransaction` for the connector                     | `Rejected`                                                                                                     |
| `RequestStartTransaction` for the EVSE                         | `Rejected` (`TxInProgress`) with a transaction; with only a cable in, the transaction starts at that connector |
| `ReserveNow` (1.6: the connector; 2.x: the EVSE)               | `Occupied`                                                                                                     |
| Set a status that says "in use" (`Preparing`, `Charging`, ...) | Ignored with a warning, unless it is forced as an out-of-table transition                                      |

A start that waits for its authorization while a cable goes into another
connector of the EVSE ends with `evseBusy` too.

What the CSMS sees of a connector that is free itself:

- OCPP 1.6 has no EVSE, so the connector is reported `Unavailable` while the
  EVSE is in use and `Available` when it is free again. Its availability stays
  `Operative`. A connector that is `Faulted`, `Reserved` or Inoperative keeps
  that.
- OCPP 2.x reports nothing for it: it stays `Available`, and the EVSE says that
  it is in use (2.0.1 G01.FR.08).

A remote start that names an EVSE with no cable in uses the EVSE's first
connector that is Operative and not faulted, and the transaction stays there: a
cable that then goes into another connector is refused.

## Availability

On OCPP 2.x the station, each EVSE and each connector have an availability of
their own, and a connector is `Available` only when all three are `Operative`
(2.0.1 G03 / G04 Note 1):

- `ChangeAvailability` for an EVSE takes its operative connectors `Unavailable`
  and later gives each its own state back: a connector that was set `Inoperative`
  itself stays `Unavailable` (G03.FR.06, G03.FR.07). With `evse.connectorId` it
  changes that connector only. An EVSE with one connector and that connector are
  the same outlet and share one value.
- A change below a level that is `Inoperative` is `Accepted` and shows when that
  level is `Operative` again.
- While a transaction runs on the EVSE the answer is `Scheduled`; the connector
  with the transaction changes when it ends, the others at once.
- All of it survives a restart (G03.FR.08, G04.FR.09).

OCPP 1.6 has no such levels: connector 0 is "the Charge Point and all Connectors"
(§5.2), and the latest request for a connector counts. One that is set `Operative`
while the station is `Inoperative` comes back at once. A 2.x station has the three
levels with and without a `topology`.

## Requests that name an EVSE

What a 2.x request for an EVSE with several connectors means:

| Request                                 | On the EVSE                                                                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `Reset` with `evseId`                   | Stops (or, `OnIdle`, waits for) the transaction of any of its connectors, then resets them all                 |
| `TriggerMessage`, `StatusNotification`  | One per connector                                                                                              |
| `TriggerMessage`, `MeterValues`         | One for the EVSE, from the connector in use, else the first; clock-aligned samples without a transaction too   |
| `GetVariables`, reports, monitors       | `EVSE.AvailabilityState` is `Occupied` while one connector is in use; `Connector.AvailabilityState` is its own |
| `RequestStartTransaction` before a plug | With `TxStartPoint` `EVConnected`, the transaction starts at the connector the cable goes into                 |

`Connector.ConnectorType` is there for a connector whose `connectorType` the
topology gives.
Each connector keeps a meter register of its own, so the register the EVSE reports
changes with the connector in use.

## Reservations

On OCPP 2.x a reservation is of the EVSE (`evseId`), and all of its connectors are
reported `Reserved` (2.0.1 H01.FR.20, H01.FR.23):

- `ReserveNow` is `Occupied` while one connector is in use or the EVSE is reserved,
  and `Faulted` or `Unavailable` only when no connector is left that could serve.
- Another idToken starts on none of the connectors. The reserved one uses the
  reservation up on any of them, and the others are `Available` again.
- A connector that becomes `Faulted` or `Unavailable` shows that; the reservation
  ends (`ReservationStatusUpdate` `Removed`, H01.FR.16, H01.FR.17) when all of them
  are. One that recovers is `Reserved` again.

A `ReserveNow` with a `connectorType` and no `evseId` is for one EVSE with a
connector of that type, on a station whose topology gives types:

- The EVSEs with the type are the ones asked for: `Occupied`, `Faulted` or
  `Unavailable` when all of them are, `Rejected` when the station has none. It needs
  `ReservationCtrlr.NonEvseSpecific`, like one without a type.
- Another idToken cannot take the last EVSE the reservation could have, and is free
  to use the others. The reserved one uses it up on an EVSE with the type.
- When no EVSE with the type is left over, all connectors of those EVSEs report
  `Reserved` (H01.FR.24).

With an `evseId` the type is only checked: `Rejected` if the EVSE does not have it. A
topology without types, or no topology, ignores `connectorType`.

On OCPP 1.6 a reservation is of the connector it names, and the other connector of
the EVSE stays free. In every version a reservation that names none (1.6 connector
0, 2.x no `evseId`) needs an EVSE of its own, however many connectors that has.

## Charging profiles

On OCPP 2.x a profile with an `evseId` is of the EVSE and limits the connector that
is in use, whichever it is. `GetChargingProfiles` reports it once,
`GetCompositeSchedule` answers for the connector in use, and a `TxProfile` ends with
the transaction. The status of the charge point lists the profiles at every
connector of the EVSE. They are removed with the last connector of the EVSE.

On OCPP 1.6 a profile is of the connector it names.

## Snapshot files

A [snapshot file](state-persistence.md) of a station whose EVSEs have several
connectors names the connectors of each EVSE (`"topology": { "evses": [[1, 2], [3]] }`)
and can only be imported into a station with the same grouping. The three levels of
availability come back as they were, on 2.x also those of a station with one
connector per EVSE; its file is as before.

## State of the work

This is stage M7 of the [station core plan](../analyses/station-core.md), and it is
complete: the option, its storage, the addresses above in the messages the station
sends, one connector of an EVSE in use at a time, availability on three levels, the
requests that name an EVSE, and the snapshot file.
