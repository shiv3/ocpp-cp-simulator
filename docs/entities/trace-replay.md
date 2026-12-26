---
title: trace replay subcommand
type: entity
summary: "`ocpp-cp-sim trace replay` — plays the station side of one recorded station from a trace file against a live CSMS (recorded CALLs in order with scaled gaps, recorded replies to the CSMS's CALLs) and prints whether the CSMS did what it did when recorded; a pure planner, matcher, rewriter and verdict in packages/trace and a WebSocket player in the CLI; exit 0 reproduced, 1 diverged, 2 bad input or connection error."
sources:
  - packages/trace/src/replay/
  - apps/cli/src/traceReplay/
  - apps/cli/src/traceReplay/__tests__/
  - apps/cli/src/__tests__/traceReplay.bun.test.ts
  - "issue #1618"
related:
  - cli.md
  - trace-check.md
  - trace-to-scenario.md
  - analyze.md
  - ../concepts/trace-format.md
updated: 2026-12-26
---

# `trace replay` subcommand

```bash
ocpp-cp-sim trace replay <trace.jsonl | -> --csms <ws-url> [--cp-id <id>]
                         [--identity <id>] [--ocpp-version 1.6|2.0.1|2.1]
                         [--speed <factor> | --no-wait] [--max-gap <ms>]
                         [--keep-timestamps] [--raw]
                         [--on-unexpected-call not-implemented|fail]
                         [--reply-timeout <ms>] [--csms-call-timeout <ms>] [--settle <ms>]
                         [--connect-timeout <ms>] [--basic-auth-user <u>] [--basic-auth-pass <p>]
                         [--json] [--max-shown <n>] [--trace-output <path>]
```

Someone records the traffic of a real charging station (a
[trace file](../concepts/trace-format.md), JSON Lines of v1.1 records or one JSON
array; `-` reads stdin). `trace replay` plays the **station side** of that
recording against a CSMS, so the recorded behaviour can be reproduced and a CSMS
regression-tested with traffic from the field (#1618). It is a **wire-level
player**: it does not start the station engine, has no connectors, meter or
state, and sends what the recording says. To drive the real engine instead, use
a [scenario](../concepts/scenario-format.md), which
[`trace to-scenario`](trace-to-scenario.md) can write from a recording. The command needs none of the
optional `@open-ocpp-trace/*` packages; only `--trace-output` of the replay
(below) does.

| Exit | Meaning                                                                                                                                                                                                                                                                    |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Reproduced: every reply that could be compared (the recording had one, and so did the live run) has the recorded status fields, and every recorded CSMS CALL arrived in order. A CALL the recording has no reply for is not compared (counted as "without recorded reply") |
| 1    | Diverged (listed), or stopped early by `--on-unexpected-call fail`                                                                                                                                                                                                         |
| 2    | Bad flags, unreadable or unusable trace, a CSMS that cannot be reached or a connection lost mid-replay                                                                                                                                                                     |

## What it does

1. **Selects one station.** `--cp-id` picks the `chargePointId`. A file with
   several stations and no `--cp-id` is an error that lists the ids. A station
   whose records mix OCPP versions is refused. The URL is `--csms` plus the
   station's id as a percent-encoded path segment (`--identity` replaces the id),
   the same way the simulator builds it.
2. **Connects** with the subprotocol of the recorded `ocppVersion`
   (`ocpp1.6`, `ocpp2.0.1`, `ocpp2.1`); `--ocpp-version` overrides it. A CSMS
   that selects another subprotocol is an error. `--basic-auth-user` (default:
   the station identity) and `--basic-auth-pass` send HTTP Basic Auth in the
   handshake, as the station does (the same flags as a station run). The password
   is never printed in a message, written to the `--trace-output` file or left in
   a URL shown in an error: the URL of a message has its user, password and query
   removed. Client certificates and custom TLS settings are not supported.
   **One socket is used for the whole replay.** The trace format has no
   connection events, so a trace that holds several connections of the station
   (a reboot, a reconnect) is replayed as one: the BootNotification after the
   reboot is just another CALL, and the recorded time between the connections
   is kept as idle time.
3. **Sends every recorded `cp-to-csms` CALL, in recorded order.**
   - Before CALL _n_ the player waits for the live reply to every earlier CALL
     whose reply the recording had already received at that point. CALLs the
     recording sent without waiting for a reply are sent without waiting. No
     concurrency is invented.
   - It also waits for the **CSMS CALLs recorded before it** (RemoteStart then the
     StartTransaction it caused, TriggerMessage then the triggered message, Reset
     then the BootNotification): the live CSMS must send them first, and the
     replay answers them. A CALL waits for a given CSMS CALL at most
     `--csms-call-timeout` ms (default 10 000); after that the CSMS CALL is
     reported missing and nothing waits for it again.
   - The timing has two parts, and a CALL goes out at the later of them: the
     **recorded time between the CALLs** keeps the total recorded time (idle
     minutes included), and the **think time** after the last thing the CALL
     waited for (a reply, a CSMS CALL) is the recorded time between the record
     before the CALL and the CALL.
   - `--speed <f>` divides both (`2` = twice as fast). `--speed 0` or `--no-wait`
     sends as fast as the replies and CSMS CALLs allow. `--max-gap <ms>` caps
     each single step of the timeline and each think time, after scaling.
   - A reply that does not come within `--reply-timeout` (default 30 000 ms) is
     a divergence, and the replay goes on. `--on-unexpected-call fail` and a lost
     connection stop the replay at once; the CALLs still waiting for a reply are
     reported `abandoned` (the verdict says why it stopped).
4. **Answers the CSMS's CALLs** from the recording ([matching](#matching-the-csmss-calls)).
5. **Compares** the live CSMS with the recording and prints the
   [verdict](#verdict).

## Pairing CALLs with replies

A message id does not identify an exchange in a real recording: a station
restarts its id counter after a reboot, and some use one constant id. A CALL is
paired with the **first reply of its id, in the opposite direction, that comes
after it and before the same id is used by another CALL** of the same direction;
a reply that no open CALL waits for is ignored. The same rule pairs the CSMS's
CALLs with the station's replies. During the replay, a repeated id still in
flight (`--raw` keeps the recorded ids) is answered in order.

## Matching the CSMS's CALLs

A CALL the live CSMS sends is matched **by action, in order**: it takes the
first CSMS CALL of the recording with that action that no earlier live CALL took,
and is answered with the reply the station recorded for it (CALLRESULT or
CALLERROR), under the live message id. Only the action decides; the payload of
the live CALL is not looked at. A matched CALL whose recorded reply is missing
(the recording ended first) is answered `NotImplemented`.

- **Out of order**: a recorded CSMS CALL of another action that comes earlier in
  the recording has not arrived yet. The CALL is still answered.
- **Extra**: the recording has no CSMS CALL of that action left. With
  `--on-unexpected-call not-implemented` (default) the replay answers a
  CALLERROR `NotImplemented` and goes on; with `fail` it answers the same, then
  stops (the verdict says `aborted`). Both diverge.
- **Missing**: a recorded CSMS CALL that never arrived. After the last reply the
  player waits up to `--settle` ms (default 2000) for the missing ones.

The station's recorded reply delay is not reproduced: the answer goes out at
once.

## What is rewritten

The list is short and fixed. Everything else is sent as recorded.

| Rewrite               | Rule                                                                                                                                                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Message ids           | Every CALL gets a fresh UUID; a reply to a CSMS CALL carries that CALL's live id.                                                                                                                                                                                                              |
| `transactionId` (1.6) | The id of the live StartTransaction.conf replaces the recorded one (matched by the recorded StartTransaction.conf) in the top-level `transactionId` of later `MeterValues` and `StopTransaction`. Nothing else. 2.x needs none: the station chooses `transactionInfo.transactionId` itself.    |
| Timestamps            | Every string that is a full ISO 8601 date-time, at any depth of a station frame (CALLs and replies), moves by `send time - recorded time of that frame`. A frame without a usable record timestamp is not shifted. Differences inside one frame (a sample taken 5 s before the send) are kept. |
| `--keep-timestamps`   | Turns the timestamp rewrite off.                                                                                                                                                                                                                                                               |
| `--raw`               | Sends every frame exactly as recorded (`raw` text when the record has it, else rebuilt from the payload): no `transactionId` and no timestamp rewrite, and CALLs keep their **recorded** message ids. The only change is the message id of a reply to a CSMS CALL, which must be the live one. |

Timestamps follow the send time. `--speed` divides the recorded waits between
CALLs, but the player still waits for the live replies and CSMS CALLs a CALL
depends on, and timestamps inside one frame keep their recorded differences; so
the timeline the CSMS sees is shorter, not exactly `speed` times shorter.
`--no-wait` sends without recorded waits, which puts the timestamps close
together.

## Verdict

For every CALL sent, the live reply is compared with the recorded one:

- a CALLRESULT is compared by its **status fields**: every string at a key named
  `status` or ending in `Status`, wherever nested (`idTagInfo.status`,
  `idTokenInfo.status`, `chargingProfileStatus`, ...). Ids and times the CSMS
  assigns (`transactionId`, `currentTime`, `interval`) are not compared;
- a CALLERROR is compared by its `errorCode`;
- a CALLRESULT against a CALLERROR is different;
- a CALL the recording has no reply for is `no-recorded-reply`: not compared,
  never a divergence, whatever the live CSMS did;
- otherwise no reply in time is `no-reply`; a CALL still waiting when the replay
  stopped is `abandoned`.

CSMS CALLs are `matched`, `out-of-order`, `extra`, or listed as missing. The
replay is **reproduced** when no CALL differs or lacks a reply, nothing is out of
order, extra or missing, and the run was not cut short.

```text
DIVERGED: CP001
  CALLs: 9 equal, 2 different, 0 without reply, 0 without recorded reply
  CSMS CALLs: 1 matched, 0 out of order, 0 extra, 0 missing

  CALL #3 Authorize (3f2a...): idTagInfo.status recorded "Accepted", live "Blocked"
```

`--json` prints one object: `reproduced`, `chargePointId`, `ocppVersion`,
`calls` (`index`, `action`, `recordedMessageId`, `sentMessageId`, `outcome`,
`differences` of `path` / `recorded` / `live`), `csmsCalls`, `missingCsmsCalls`,
`aborted` and a `summary` of counts. `--max-shown` caps the listed problems of the
text output (default 20).

## Comparing the traffic: `--trace-output`

`--trace-output <path>` writes the replay's own wire traffic as a trace, in the
same format and with the same adapter as `--trace-output` of a station run. The
replay's trace and the recording can be compared with `diff` after masking ids
and times, or with [`trace check`](trace-check.md) and
[`analyze`](analyze.md).

The file is **emptied when the replay opens it**, before the connection is
made, even when the connection then fails: unlike `--trace-output` of a station
run, it does not append. Choose a new path. A path that is the recording itself
(the same path, a symlink or a hard link to it) is refused with exit 2 before
anything is read or written.

## Records that are not OCPP-J

A recorder writes a line for a frame that did not parse as an OCPP-J array, with
`meta.malformed` and no `messageType`. `trace replay` leaves such records out,
prints a warning with their count on stderr and replays the rest; the file as a
whole is not refused (`trace check` still is, as before).

## Not covered

- Client certificates and `wss://` options beyond the runtime's defaults; SOAP
  traces; frames that are not valid OCPP-J arrays; separate connections of one
  station (see above).
- The recorded timing of the station's replies to CSMS CALLs.
- Reacting to a CSMS CALL beyond the recorded reply: a replayed `RemoteStart`
  does not start anything; the recording's own StartTransaction follows by its
  recorded gap.
- Comparing payload members other than status fields and error codes.

## Tests

The pure parts (planning, matching, rewriting, verdict, the player against a
fake transport on a virtual clock) have unit tests in
[`packages/trace/src/replay/__tests__/`](../../packages/trace/src/replay/__tests__/).
[`traceReplay.bun.test.ts`](../../apps/cli/src/__tests__/traceReplay.bun.test.ts)
records short 1.6 and 2.0.1 sessions of the simulator with `--trace-output`
against a scripted CSMS, replays them with the real CLI against a fresh CSMS
(reproduced, with a different transaction id carried over), against a CSMS that
answers one call differently (the diverging call is named) and against CSMS that
sends too little or too much, and checks the exit codes.
