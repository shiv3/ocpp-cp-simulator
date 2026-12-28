---
title: Log format
type: concept
summary: One log-line shape (`timestamp` / `level` / `type` / `message` / `cpId`) shared by daemon stderr in `--log-format json`, the `logs` table, the browser log download and the `logs.get` RPC — plus the newest-first `limit` windowing rules.
sources:
  - apps/cli/src/server/ (logs.get / logs.clear)
  - packages/trace/src/logEntryToTrace.ts
  - packages/core/src/cp/shared/Logger.ts
  - packages/contracts/src/redaction.ts
  - packages/contracts/src/redactionPrecheck.ts
related:
  - error-reporting.md
  - ../entities/daemon.md
  - ../entities/docker-image.md
  - state-persistence.md
  - trace-format.md
  - ../entities/analyze.md
  - ../entities/cli.md
updated: 2026-12-28
---

# Log format

By default the [daemon](../entities/daemon.md) writes human-readable log lines:

```
[2026-06-01T11:18:38.409Z] [INFO] [OCPP] Boot notification accepted
[2026-06-01T11:18:38.409Z] [INFO] [WebSocket] Sent: [2,"…","StatusNotification",{"connectorId":0,"errorCode":"NoError","status":"Available"}]
```

Pass `--log-format json` to switch to JSON Lines — one object per line,
including the `[server] xxx` setup chatter:

```json
{"timestamp":"2026-06-01T11:18:38.373Z","level":"INFO","type":"Server","message":"Listening on http://127.0.0.1:9700 (socket.io)"}
{"timestamp":"2026-06-01T11:18:38.409Z","level":"INFO","type":"OCPP","message":"Boot notification accepted","cpId":"CP001"}
{"timestamp":"2026-06-01T11:18:38.409Z","level":"INFO","type":"WebSocket","message":"Sent: [2,…]","cpId":"CP001"}
```

The shape (`timestamp` / `level` / `type` / `message` / optional `cpId`) is
identical to:

- the rows persisted in the `logs` table ([State persistence](state-persistence.md)),
- the JSON Lines file produced by the browser's "Download" button in the log
  viewer,
- the result of the `logs.get` RPC method.

So you can pipe daemon stderr into the same `jq` pipeline that consumes a
downloaded log file (see [Docker image → Structured logs](../entities/docker-image.md#structured-logs)
for an example). The same lines are what the [trace adapter](trace-format.md#producing-records)
turns into trace records, which is how [`analyze --from-daemon`](../entities/analyze.md#reading-from-a-running-daemon---from-daemon)
works without a trace file.

## Lines on a simulated clock

A station's line carries the station's time, the clock its frames use. The daemon's
own lines keep the wall clock. On a [simulated clock](simulated-time.md) the console
and `--log-file` therefore mark the station's lines:

```
[2031-02-03T04:20:00.000Z sim] [INFO] [WebSocket] Sent: [2,"…","Heartbeat",{}]
{"timestamp":"2031-02-03T04:20:00.000Z","level":"INFO","type":"WebSocket","message":"Sent: [2,…]","cpId":"CP001","clock":"simulated"}
```

Without a simulated clock the lines are as shown above. The `logs` table, `logs.get`
and the uploaded files hold station lines only and carry no mark.

Simulated time can stand still or go back, for example when a daemon starts again on
the same `--state-db` with an earlier `--time-origin`. The order of the lines and the
retention go by the order in which they were written, never by their time.

> **Changed in 0.12.0.** These lines used to carry the wall clock's time, so a
> `GetDiagnostics` or `GetLog` window in station time selected none of them (#1739).

## Level and file output

`--log-level debug|info|warn|error` (default `debug`, nothing is dropped) filters what the daemon writes to the console, and `--log-file <path>` copies the same lines into a file (#621). Both wrap `console.debug/info/warn/error`, which is how the Logger prints its four levels, so the wire lines (`[WebSocket] Sent:` / `Received:`) are in the file exactly as on stdout, in `plain` or `json`. The `[server] …` setup chatter goes to stderr only. The `logs` table and `logs.get` are the post-mortem record and keep every entry whatever the level. Without either flag the console is not wrapped at all.

The file rotates by size (`--log-max-size 10m`, `512k` or bytes: the line that would pass the limit goes to a fresh file), by date (`--log-rotate-daily`, local time; a file left by an earlier run counts as the day it was last written) or both, keeping `--log-keep` rotated files (default `5`): `daemon.log`, `daemon.log.1` (newest) … `daemon.log.5`; the oldest is deleted. A write error is reported once on stderr and the file is dropped; the daemon keeps running. The code lives in `apps/cli/src/logSink.ts`, outside `core`.

## Redaction

The charge point's `Logger` runs each message through the shared text
redactor ([`redaction.ts`](../../packages/contracts/src/redaction.ts)) before it
reaches the console, the `logs` table or a log listener (the CLI `log` event,
the Socket.IO log push). In an OCPP-J frame logged as `Sent:` / `Received:`
it replaces with `[redacted]`:

- the `value` of a 1.6 `{ "key", "value" }` entry whose key is
  `AuthorizationKey` (or another sensitive key name: `ApiKey`, `ApnPassword`,
  `BasicAuthPassword`, `Password`, `PrivateKey`, `SimPin`, `TlsKey`) — a
  `ChangeConfiguration`, a `GetConfiguration` answer;
- the `attributeValue` of a 2.0.1 `{ "variable": { "name" }, "attributeValue" }`
  entry whose variable is `BasicAuthPassword` or `AuthorizationKey` (or
  another of those key names) — a `SetVariables` request, a `GetVariables`
  answer (#400);
- in a 2.0.1 / 2.1 `SetNetworkProfile`, the `apnPassword` and the integer
  `simPin` (SIM card PIN) of `connectionData.apn`, the `key` (VPN shared
  secret) of
  `connectionData.vpn` and, in 2.1, `connectionData.basicAuthPassword`
  (#401). `vpn.password` was already caught as a `password` field;
  `connectionData.identity` stays readable. A `key` field outside a `vpn`
  object stays readable too: it names a 1.6 configuration entry.

A line that cannot hold a named secret skips the passes that look for one
([`redactionPrecheck.ts`](../../packages/contracts/src/redactionPrecheck.ts)):
it has none of the key names in any case or with `-` / `_` between letters, no
`vpn`, no backslash, no character outside ASCII and no run of separators. The
text that comes out is the same with and without this check;
`redactionPrecheck.test.ts` compares the two over a generated corpus. A new
pass that goes by anything else needs its own condition there. Credentials in
URLs and bearer tokens are looked for in every line.

This is the rule the structured redactor applies to the `csms_call_received`
payload and to scenario reports ([CLI → CSMS call events](../entities/cli.md#csms-call-events)),
with one predicate for the variable names, so for the fields above a frame's
log line and its event hide the same values. They differ in form: where the
log line shows `[redacted]` for a field named after a secret (`password`,
`apnPassword`, `basicAuthPassword`, `simPin`, `apiKey`, …), the structured redactor
drops the field. Both ignore case, `-` and `_` in a field name (`Password`,
`tls_key`, `authorization_key=…`), but the text redactor is stricter: it
also hides a name that ends in a secret name (`api_password`, `OED_API_KEY`,
`oedApiKey`, `tlsPrivateKey`), where the structured redactor drops only an
exact secret name and keeps such a field (#515). The match is on JSON
object shapes. An OCPP-S (SOAP XML) envelope logged as `SOAP request` /
`SOAP reply` gets the same two rules in XML form: the text of the `<value>`
following a `<key>` that names a sensitive key (up to three simple siblings,
such as `<readonly>`, may sit between), and the text of an element whose
local name ends in a secret name (`<cs:basicAuthPassword>`). A duplicated key does not hide a secret — `JSON.parse`
keeps the last copy, so any copy of `key` / `variable` makes the entry
sensitive and every copy of `value` / `attributeValue`, and of the `key` in
every `vpn` member, is redacted. A redacted scalar inside a JSON member
(string, number such as `simPin`, boolean, `null`) becomes the quoted string
`"[redacted]"`, so the frame stays valid JSON: the [trace adapter](trace-format.md#producing-records)
gets no record from a `Sent:` / `Received:` line it cannot parse (#401). An
object or array held by a secret-named member is replaced whole by the same
`"[redacted]"`, so `{"password":{"a":"b"}}` logs `{"password":"[redacted]"}`
(#515). Outside a complete JSON object (non-JSON text, a truncated frame), a
quoted value ends at its first unescaped matching quote (an escaped quote,
`"ab\"cd"`, does not end it). On the value's first line any such quote ends
it, unless a secret-named assignment comes before it: the value then fails
closed to the end of that line, so `password="a privateKey='S1 x" y S2'`
logs `password="[redacted]"` (#531). On a later line (after a raw newline, or a backslash before the line
end) it ends the value only when whitespace, `,`, `}`, `]` or the end of the
text follows it and no `:` / `=` (optionally followed by whitespace) precedes
it, so `password="line1\nline2" x` logs `password="[redacted]" x` while the
quote opening the next line's `privateKey="SECRET"` does not end
`password="a` (#401, #519). Nor does it run over another secret-named
assignment (`name=` or `name:`, quoted or bare) before that quote. Without
such a quote, or across such an assignment, the value is redacted to the end
of its first line and the next line's assignments are matched on their own.
A value starting with `-----BEGIN` (a PEM, after optional whitespace) ends
only at a quote that follows its `-----END …-----` marker (a label of
letters, digits, spaces and dots; whitespace or a `\n` / `\r` escape, at any escaping depth, before the
quote) with no secret-named assignment before it, even after a backslash,
whatever quotes its body holds; otherwise the rest of the message is
redacted (#519). Both rules fail closed, so they over-redact: a truncated
value followed by a later line that ends in a delimited quote swallows it
(`password="a\nuser=bob" x` logs `password="[redacted]" x`), and a PEM
without its `-----END …-----"` hides everything after it, later assignments
included — inside a JSON string (a single-quoted
`{"msg":"privateKey='-----BEGIN…'"}`) it also cuts the frame, which then no
longer parses for the trace adapter. Limit: when the quote on a later line is followed by any other
character (`;`, `)`, a letter) or preceded by `=` / `:`, the value is
redacted only to the end of its first line and its later lines stay
readable.

JSON logged inside a string, such as a `DataTransfer` `data` field or an
error message quoting a payload, has escaped quotes:
`{\"privateKey\":\"S1\"}`. A value opened by an escaped quote (one to seven
backslashes, so up to three serializations: `\\\"` included) ends at the
first quote after the same backslash run; an escaped quote of the value
(`\\\"` inside `\"…\"`) does not end it. It keeps the escape when redacted
(`{\"privateKey\":\"[redacted]\"}`, and a number:
`{\"simPin\":\"[redacted]\"}`), so the string holding it still parses. Like a
value's first line, it does not run over a secret-named assignment and
fails closed to the end of its line; a PEM behind an escaped quote follows
the PEM rule above, across lines. An object or array value
(`{\"privateKey\":{\"kty\":…}}`) is redacted up to the bracket that closes
it, so `{"data":"{\"privateKey\":{…}}","n":1}` logs
`{"data":"{\"privateKey\":\"[redacted]\"}","n":1}` (#531). The closing
bracket is found by counting brackets outside the strings of the value, whose
quotes may be escaped like the name, plain, or a mix of both
(`password\":{"d":"S1"}`); a bracket inside a string does not count. When the
brackets never balance, the value fails closed to the end of its line. The
outer frame then still parses but the JSON inside the string is cut. Limits: a run of more than seven backslashes is not matched
at all, and only secret-named members get this: the 1.6 `{ key, value }`, 2.0.1
`variable` / `attributeValue` and `vpn.key` shapes are matched on unescaped
JSON objects only. Escaped JSON indented with raw newlines
(`"{\"privateKey\": {\n  \"d\": \"S1\"…`, which `JSON.stringify` never
emits) leaves the members after the first line readable.
A regex engine may give up on, or crawl through, a very long value: under Bun
(JavaScriptCore) a quoted value of some 50k characters was logged in clear
while Node (V8) redacted it (#547), and one regex over a value ran at some
8 µs per character, seconds for `password="___…` with 200k characters (#567).
Only the opening of a quoted or escaped-quote assignment (name, separator,
quote) is matched by a regex; its value is cut in code, by the same rules as
above (PEM, delimiter-checked quote on a later line, first unescaped quote,
end of line), failing closed. A 200k-character value takes milliseconds on both
runtimes, and the timing rows in the redaction tests have the same 2 s budget
under both. The redaction tests run under both vitest and `bun test`
(`packages/core/src/cp/shared/__tests__/redaction.bun.test.ts`).

## WebSocket close lines

Every socket close logs
`WebSocket closed: code=…, reason=…, wasClean=…, cause=…` at INFO
(`WEBSOCKET`). `cause` names who closed it: `network` (the peer or the
network), `manual` (an operator disconnect or a dispose), `internal` (a reset)
or `simulated` (a [network-simulation](network-simulation.md) cut) (#474).

The line can come after the next connection is already open. A socket the
charge point closed itself fires its close asynchronously: a reset, or a
`disconnect` or network-simulation cut followed by a `connect`. When the next connect starts before that close
has landed, the charge point is told then, with `code` 1005: its
`disconnected` event precedes the replacement's `connected`. The late close
only logs this line, with the real code, and leaves the new connection alone
(#478).

## WebSocket handshake failures

A CSMS that refuses the upgrade produces, in CLI/daemon mode on Bun 1.4.4:

```
[ERROR] [WebSocket] WebSocket error: WebSocket connection to 'ws://…' failed: Expected 101 status code: 401
[INFO]  [WebSocket] WebSocket closed: code=1006, reason=none, wasClean=false, cause=network
[ERROR] [WebSocket] WebSocket upgrade refused: HTTP 401 — credentials refused, or the CSMS considers the connection insecure for its security profile (diagnostic GET after the handshake failed)
```

Bun 1.4.3 and earlier write the first two lines differently: the error
message ends at `Expected 101 status code`, with no status, and the close
reads `code=1002, reason=Expected 101 status code`. The third line is the
same on both.

The third line is the one that names the cause (#288). It exists because the
runtime will not say enough: Bun 1.4.3 reports 401, 404 and a 301 redirect
with the identical `code=1002, Expected 101 status code`, and Bun 1.4.4
closes every failed attempt with a blank 1006 and quotes only the status in
the error message, never a redirect's `Location`. So after a refused
handshake the daemon replays it as one plain `GET` with the same headers and
logs the status that comes back. The probe is triggered by
`Expected 101 status code` in the error message (Bun 1.4.4) or by the 1002
close (Bun 1.4.3), never by a blank 1006 alone (#1033). A `3xx` also logs its `Location`, which is
what a cleartext `ws://` to a TLS-only edge looks like.

Two properties worth knowing, because the line is a diagnostic and not a
protocol event:

- **It costs one extra request, and only on failure.** The probe runs at most
  once a minute per charge point and resets on a successful open, so the
  reconnect loop does not multiply the CSMS's request rate. A failed attempt
  that is not a refused upgrade (a TCP failure, a DNS failure, a TLS
  failure) never triggers it: on Bun 1.4.4 neither its error message nor
  its close quotes `Expected 101 status code` (#1033).
- **It never follows a redirect**, so the station's credentials are not
  forwarded to whatever host `Location` names.

Under Node the `ws` client reports the status itself and no probe is made.
Browser local mode has neither: the DOM `WebSocket` hides the handshake, which
is why this is a daemon-side line only.

## "No handler for action result"

On OCPP 1.6J, `[WARN] [OCPP] No handler for action result: <action>` means the
CSMS answered a CALL the station sent and nothing on the station consumes that
answer. Five CP-initiated notifications whose confirmation is empty by spec
had no result handler before #407 and logged it on every normal
acknowledgement: `FirmwareStatusNotification`, `DiagnosticsStatusNotification`
(1.6 core), `SecurityEventNotification`, `LogStatusNotification`,
`SignedFirmwareStatusNotification` (Security Whitepaper). They now log
`<action> acknowledged` at DEBUG, so a reconnect-heavy station does not
inflate the WARN rate. They are not the only empty 1.6 confirmations:
`StatusNotification.conf` and `MeterValues.conf` are empty too, and already
had their own result handlers, which log at DEBUG.

`SignCertificate.conf` is not empty: it carries a `status`. Since #410 it has
its own result handler too. `Accepted` logs
`SignCertificate accepted by the CSMS; awaiting CertificateSigned.req` at INFO;
any other status (`Rejected`, or a value outside the spec) logs
`SignCertificate not accepted by the CSMS (status <status>); certificate renewal will not happen`
at WARN. The status is only logged: the `sign_certificate` method and
`ExtendedTriggerMessage(SignChargePointCertificate)` still return once the
request is queued, without the answer. With it, each of the 14 station-initiated
1.6J actions listed in [Expert OCPP calls](expert-ocpp-calls.md#what-is-sent)
has a result handler, so none of them logs the warning on its answer. OCPP 2.x
and the SOAP transports never log this line. Since #456 the 2.x handler logs
its own `SignCertificateResponse` lines:
`[v2.0.1] SignCertificate accepted by the CSMS; awaiting CertificateSigned` at
INFO, otherwise
`[v2.0.1] SignCertificate not accepted by the CSMS (status <status>); the CSR stays pending`
at WARN ([Security profiles](security-profiles.md#ocpp-201-and-21-behaviour)).

## Related RPC methods

| Method        | Params                                                                               | Returns / purpose                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `logs.get`    | `{ "cpId": string, "limit"?: number, "offset"?: number, "order"?: "asc" \| "desc" }` | Log rows for the CP. Falls back to the in-memory Logger buffer when `--state-db` is not set. See [Log windowing](#log-windowing). |
| `logs.info`   | `{ "cpId": string }`                                                                 | `{ kept, dropped, cleared, oldestTimestamp }`: what is missing before the first row of `logs.get` ([Retention](#retention)).      |
| `logs.clear`  | `{ "cpId": string }`                                                                 | Delete the CP's log rows, stored and in memory.                                                                                   |
| `state.reset` | `{}`                                                                                 | Truncate every simulator-owned table (logs included), then disconnect/forget every in-memory CP. Schema is preserved.             |

### Log windowing

`limit` selects the **most recent** N entries, not the oldest — so
`{"limit": 200}` answers "what just happened?" on a charge point that has been
up for days.

| Params                            | Returns                                                     |
| --------------------------------- | ----------------------------------------------------------- |
| _(none)_                          | Every entry, oldest first.                                  |
| `{"limit": 100}`                  | The newest 100, oldest first within the window.             |
| `{"limit": 100, "offset": 100}`   | The 100 entries before those — `offset` pages back in time. |
| `{"limit": 100, "order": "desc"}` | The newest 100, newest first.                               |

> **Changed in 0.7.6.** `limit` used to return the _oldest_ N, which meant no
> limit could reach recent activity on a long-running charge point. A client
> that wants the old behaviour can page from the far end with `offset`, or omit
> `limit` and slice the full result itself. The MCP `get_logs` tool follows the
> same semantics.

## Retention

- In memory (what `logs.get` returns without `--state-db`, and what GetLog,
  GetDiagnostics and the diagnostic bundle upload): the newest 10,000 lines of a
  charge point (`--log-max-lines-per-cp <n>`) and 1,000,000 of all charge points
  together (`--log-max-lines <n>`); 0 is no limit. Over the common limit the
  charge point that holds most loses its oldest line, so a busy one does not
  push out the few lines of a quiet one. Lost on restart.
- With `--state-db`: the `logs` table, batched writes (50 entries / 500 ms),
  trimmed to 10 k rows per CP by default (`--log-db-max-rows-per-cp <n>` or
  `OCPP_CP_LOG_DB_MAX_ROWS_PER_CP`; 0 or less than 100 means 100, because
  persistence is never switched off), cleared by `logs.clear` or `state.reset`.
- "Oldest" is the line written first. The time of a line does not count: on a
  simulated clock it can stand still or go back.
- Nothing is cut silently. `logs.info` says what `logs.get`, a plain list,
  cannot: `kept` lines, `dropped` by a limit since the start or the last clear,
  `cleared` when somebody cleared the log since the daemon started, and
  `oldestTimestamp`, the time of the first line kept. With `--state-db`,
  `dropped` and `cleared` are stored (table `log_gaps`) and survive a restart;
  removing the charge point or `state.reset` forgets them. A database from a
  version that did not count holds no number for a charge point with 100 rows or
  more: `dropped` is `null` until the retention removes rows again, and from then
  on the number is a lower bound. Ask it after `logs.get`, so that the count is
  never too low. The first line of an uploaded log is
  `{"truncated":N,"dropped":M}` (GetLog, bundle) or a sentence
  (GetDiagnostics); a console download starts with `{"cpId":…,"dropped":M}` and
  says so in its message; `analyze --from-daemon` and the Session Analysis tab
  [mark what they cannot be sure of](../entities/analyze.md#when-older-lines-are-missing).
- A `--trace-output` file ([Trace format](trace-format.md)) is the only source
  guaranteed to hold every wire frame since the process last (re)started.
