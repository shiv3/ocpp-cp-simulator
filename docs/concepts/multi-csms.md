---
title: Several CSMSs in one simulator
type: concept
summary: One simulator process serving stations of several CSMSs - a separate OCPP identity beside cpId, the CSMS named once per fleet-template group, the console's CSMS label and filter, and what keeps a dead or slow CSMS from delaying the others.
sources:
  - packages/core/src/cp/domain/charge-point/ChargePoint.ts (ocppIdentity)
  - packages/core/src/cp/infrastructure/charge-point/createDefaultTransport.ts
  - packages/contracts/src/schemas/cp.ts (ocppIdentity)
  - packages/contracts/src/schemas/fleet.ts (fleetGroupCsmsSchema)
  - apps/cli/src/server/rpc/cpProvisioning.ts (planFleet)
  - apps/cli/src/server/registry/identityRename.ts
  - packages/core/src/cp/infrastructure/persistence/migrations/0043-ocpp-identity.ts
  - apps/web/src/console/pages/dashboard/cpRowFormat.ts (csmsOf)
  - apps/cli/src/server/__tests__/CPRegistry.multiCsms.bun.test.ts
  - apps/cli/src/server/__tests__/fleetTemplates.bun.test.ts
  - packages/core/src/cp/infrastructure/time/__tests__/steppedTime.bun.test.ts
related:
  - fleet-templates.md
  - control-plane.md
  - state-persistence.md
  - ../entities/web-console.md
updated: 2026-12-27
---

# Several CSMSs in one simulator

A process can hold stations that dial different CSMSs. Two names are involved:

- `cpId` is the process-wide key. Every RPC, MCP tool, log line, trace, message
  log entry, metric label, database row, scenario and event is addressed by it,
  and it is unique in the process.
- `ocppIdentity` (optional) is the name the station uses **on the wire**: the
  URL path (`ws://csms/<identity>`), the Basic Auth user name, the SOAP
  `chargeBoxIdentity`, the 2.x certificate request subject, the value of the
  `ChargePointIdentity` configuration key, and what an identity rename changes.
  Unset, it is the `cpId`, so every station created without it behaves exactly
  as before, and rows stored before the field existed restore unchanged
  (`charge_points.ocpp_identity` is `NULL`).

Two stations may share an `ocppIdentity` as long as they dial different CSMSs;
their `cpId`s differ. Two stations of one process with the same wire identity
**and** the same CSMS URL are almost certainly a mistake (the CSMS sees two
stations with one name): creating the second logs a warning naming both ids and
the CSMS host, but is not refused, since a test may want it. One station connected to several CSMSs at once is not
supported.

## Setting it

`cp.create`, `cp.update` (kept when the call omits it), the HTTP create body and
a fleet-template line take `ocppIdentity` (1-48 characters of letters, digits,
`.`, `_`, `~`, `-`). With `idPattern`, `{n}` / `{n:03}` in `ocppIdentity` expand
like the id. `cp.get` and the list report it in the station's config.

A CSMS that renames the station (`ChangeConfiguration ChargePointIdentity`)
changes the `ocppIdentity` at the next reboot; the `cpId` and every row stay. The
new name is not checked against other stations' `cpId`s, since it is not the
process key (it is for a station without a separate identity, as before).

## One group, one CSMS

A fleet-template group may carry `csms`: `wsUrl` and optionally `basicAuth`,
`securityProfile`, `authorizationKey`, `cpoName`, `ocppVersion`. Merge order of one
station's parameters, later wins:

1. the blueprint's `params`,
2. the `fleet.create` call's `wsUrl`,
3. the group's `csms`,
4. the line's `overrides`,

then the line's `ocppIdentity` and the resolved `cpId`. See
[Fleet templates](fleet-templates.md).

## Console

The dashboard shows each station's CSMS (`host[:port]` of its URL; never the
scheme's credentials, path or query) beside the version, with the identity in
the tooltip when it differs from the id, and a CSMS filter (`?csms=host:port`)
next to the version filter.

## Isolation

Each station owns its connection, its call queue and its timers; a CSMS that
does not answer stalls only its own stations. The "8 at a time" start queue
(`--bootstrap-concurrency`) only paces the stations one command line bootstraps
with one URL; stations restored from `--state-db`, created over the control
plane and fleet-created ones connect independently. The test
`CPRegistry.multiCsms.bun.test.ts` runs a fast CSMS, a slow one (no answer until
told), a dead one and the same identity on two of them, and checks that the fast
stations boot at once. In stepped time (`clock.advance`), `outstanding` names
the station that blocks `settled` (for the dead CSMS, `BootNotification`), and
`ignoreUnanswered: [cpId]` lets the others go on; the test
`steppedTime.bun.test.ts` covers it with the same identity on two CSMSs.
