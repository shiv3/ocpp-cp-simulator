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

## State of the work

This is stage M7 of the [station core plan](../analyses/station-core.md). Done:
the option, its storage, and the addresses above in the messages the station
sends. Not yet: only one connector of an EVSE in use at a time, availability of
the EVSE as a whole, and the CSMS requests that name an EVSE beyond its first
connector.
