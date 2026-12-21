# CitrineOS peer (OCPP 2.0.1)

CitrineOS v2.1.0, pinned by digest in `compose.yaml`, as the second OCPP 2.0.1
CSMS of the scheduled e2e (`.github/workflows/e2e.yml`, job `ocpp201-peers`).
The wiring and the ledger rules are in
[docs/entities/csms-peers.md](../../../docs/entities/csms-peers.md).

| File                  | What it is                                                                            |
| --------------------- | ------------------------------------------------------------------------------------- |
| `compose.yaml`        | server, PostGIS and RabbitMQ; OCPP-J on `127.0.0.1:8081`, REST on `127.0.0.1:8080`    |
| `seed.sh`, `seed.sql` | wait for the schema, then seed four tokens, EVSE 1 and reservation 999 for the CP id  |
| `profile.yaml`        | the run profile: the four tokens and the hook that posts CSMS-initiated calls to REST |
| `deviations.yaml`     | the known deviations against this peer (the ledger)                                   |

Run it by hand (a Docker host, from the repository root):

```sh
docker compose -f e2e/csms-peers/citrineos/compose.yaml up -d --wait
e2e/csms-peers/citrineos/seed.sh PEERCITRINE01
CSMS_COMMAND_URL=http://127.0.0.1:8080 \
  ocpp-cp-sim suite run --ocpp-version OCPP-2.0.1 --ws-url ws://127.0.0.1:8081 \
  --cp-id PEERCITRINE01 --profile e2e/csms-peers/citrineos/profile.yaml
docker compose -f e2e/csms-peers/citrineos/compose.yaml down --volumes
```

## What the seed does and why

- Four `ISO14443` tokens (8 hex digits, which CitrineOS validates) with the
  statuses Accepted, Invalid, Expired and Blocked. Templates and token types are
  not changed for this peer.
- An `EvseTypes` row for EVSE 1: without it ReserveNow finds no EVSE, logs
  "Could not find evse with id 1" and sends nothing to the station.
- Reservation 999 for the station: CancelReservation is refused when the
  reservation id is not in the database.
- `concurrentTransaction = true` on the valid token. See the next section.

## The `concurrentTransaction` seed hides a behaviour of ours

Without this flag `cert201-unlock-ongoing-transaction` fails: CitrineOS answers
the TransactionEvent (Started) of the valid token with `idTokenInfo.status =
ConcurrentTx`, because another transaction of that token is still open, and the
simulator stops its transaction (`StopTxOnInvalidId`), so UnlockConnector is
answered `Unlocked` instead of `OngoingAuthorizedTransaction`.

The open transactions come from two templates of the same run (CI run
50820141273, CitrineOS log):

| Transaction                            | Template that left it open | Frames                                                                                                                                                                                    |
| -------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `568e2877-7354-457a-8267-93c7c0229dc4` | `cert201-remote-start`     | Started 14:20:15.165 (answered Accepted), 5 x Updated until 14:20:40, then the template ends and the suite closes the socket (14:20:45). No Ended.                                        |
| `287a6218-b956-452f-af9e-b7ae1b157115` | `cert201-reset-onidle`     | Started 14:21:01.373 (answered Accepted); Reset OnIdle is answered `Scheduled` at 14:21:01.386 (the transaction is running); the template ends and the suite closes the socket. No Ended. |

The other eight transactions of the run each have exactly one Ended event, and
the CSMS answered each of them `Accepted`. So this is ours, not the CSMS's: both
templates end while their transaction is running (their graphs have no stop
node), and the suite closes the connection without ending it. No Ended is
missing where the spec demands one: nothing stopped these transactions, and OCPP
2.0.1 does not ask a station to end a transaction when its connection closes (it
reports the transaction when it connects again). CitrineOS does what a CSMS
should when a second transaction starts on a token that has one open. The seed
only lets the valid token start a second transaction; it is the right setting
for this peer as long as the templates leave transactions open. A template that
stops its transaction at the end would make it unnecessary.

## Measured

Three runs in a row (CI runs 50820141273, 50821281394, 50822268814): start-up to
a seeded stack 35 to 39 s on `ubuntu-latest`, the cert201 set about 2 min 53 s,
the job 4 min 19 s to 4 min 48 s; 24 PASS and `cert201-data-transfer` FAIL (the
ledger) every time; since #1201 all 25 PASS (run 50833929729) and the ledger is empty. Each of the 24 connects after the first template needed one
retry (2 attempts, about 112 ms): CitrineOS still holds the previous connection
of the same id for a moment after the close handshake (see `docs/entities/cli.md`,
"Connecting the next template").
