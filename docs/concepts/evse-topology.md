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

## State of the work

This is stage M7 of the [station core plan](../analyses/station-core.md). Done:
the option, its storage, the addresses above in the messages the station sends,
and one connector of an EVSE in use at a time. Not yet: availability of the EVSE
as a whole, a reservation that holds every connector of its EVSE, and the other
CSMS requests that name an EVSE beyond its first connector.
