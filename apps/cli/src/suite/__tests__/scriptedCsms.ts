import type { ServerWebSocket } from "bun";

/** What the scripted CSMS answers to BootNotification on one connection. */
export interface BootScript {
  readonly status: "Accepted" | "Pending" | "Rejected" | "Error";
  /** Answer without an interval. */
  readonly noInterval?: boolean;
  /** Close this connection this long after the answer (the CSMS dies). */
  readonly dropAfterMs?: number;
  readonly interval?: number;
}

export interface ScriptedCsms {
  readonly url: string;
  /** Actions received, per connection (0-based). */
  readonly actions: string[][];
  readonly closed: number[];
  /** The payload of every BootNotification received, in order. */
  readonly bootPayloads: unknown[];
  /** What the upgrade requests carried: Authorization, decoded, X-Api-Key. */
  readonly echoed: string[];
  /** Sends a CALL to the station on the latest connection. */
  callStation(action: string, payload: unknown): void;
  /** Hook requests received (`/hook/<name>`), in order. */
  readonly hookRequests: string[];
  /** Bodies posted to `/call`, in order. */
  readonly callRequests: Array<{ action: string; payload: unknown }>;
  /** Payloads of the StartTransaction and TransactionEvent CALLs received. */
  readonly transactionCalls: unknown[];
  /** Payloads of the StopTransaction CALLs and TransactionEvent(Ended) CALLs. */
  readonly stops: unknown[];
  /** Transactions refused as ConcurrentTx (`oneTransactionPerToken`). */
  readonly concurrentRefusals: number;
  stop(): void;
}

/**
 * What the scripted CSMS does with one deliberately bad message (the `rpc-*`
 * templates, #1169): answer with a CALLERROR (`id` "same" echoes the message
 * id, anything else is sent as written), answer with a CALLRESULT, close the
 * socket, or say nothing.
 */
export type BadAnswer =
  | {
      readonly kind: "callerror";
      readonly code: string;
      readonly id?: string;
      /** Close the socket this many ms after the answer (0: right after
       *  sending it, in the same turn). */
      readonly closeAfterMs?: number;
    }
  | { readonly kind: "callresult" }
  | { readonly kind: "close" }
  | { readonly kind: "silence" };

/** The bad messages the `rpc-*` templates send, and how this CSMS reacts. */
export interface BadMessageScript {
  /** A CALL for an action that does not exist. */
  readonly unknownAction?: BadAnswer;
  /** A frame that is not valid JSON. */
  readonly malformed?: BadAnswer;
  /** An Authorize CALL with an empty payload. */
  readonly invalidPayload?: BadAnswer;
}

/**
 * A small CSMS for the suite tests: answers BootNotification as scripted,
 * per connection (the last entry repeats), Authorize with `authorize`
 * (default Accepted) and everything else with a plain valid answer. It never
 * sends a CALL of its own, so templates that wait for one hang.
 */
export function startScriptedCsms(options: {
  boot: (connection: number, attempt: number) => BootScript;
  authorizeStatus?: string;
  /** Authorize answer per token (idTag / idToken); other tokens get `authorizeStatus`. */
  authorizeByToken?: Record<string, string>;
  ocpp201?: boolean;
  /**
   * A hostile CSMS: answers Authorize with a CALLERROR whose description
   * repeats what it received in the upgrade request (the Authorization header,
   * its decoded Basic credentials and one custom header) and some markup.
   */
  echoCredentials?: boolean;
  /**
   * What an HTTP request `GET /hook/<name>` makes this CSMS do: send this CALL
   * to the station. It is the CSMS's own REST API in these tests, the thing a
   * profile's hook would call.
   */
  hooks?: Record<string, { action: string; payload: unknown }>;
  /**
   * `POST /call` with `{action, payload}` makes this CSMS send that CALL: the
   * one generic REST endpoint a profile's `default` hook posts to. The bodies
   * are kept in `callRequests`.
   */
  callEndpoint?: boolean;
  /** StartTransaction is answered this long after it arrived. */
  startTransactionDelayMs?: number;
  /** Sent to the station right after it has been answered BootNotification. */
  sendAfterBoot?: { action: string; payload: unknown };
  /** How it reacts to the bad messages of the rpc templates (#1169). The
   *  default is the lenient answer: a CALLRESULT to everything. */
  badMessages?: BadMessageScript;
  /** Refuse every connection after the first one closed (#1169). */
  refuseReconnect?: boolean;
  /** Refuse (503) every connection for this long after a connection closed:
   *  a CSMS that is still closing the previous connection of the same id. */
  refuseAfterCloseMs?: number;
  /** How a DataTransfer is answered: a status, a CALLERROR, or (default) a bare
   *  `{}`, which has no status. */
  dataTransferAnswer?: { status: string } | "callerror";
  /**
   * How the CSMS answers the messages a station sends without a status to
   * judge (J01.FR.18, J02.FR.19, N07.FR.03): `callerror`, `silence`, or a
   * payload sent instead of the plain answer. `TransactionEvent` applies to a
   * Started or Updated event, which by default is answered with an
   * idTokenInfo when it carries an idToken (E01.FR.12).
   */
  answers?: Partial<
    Record<
      "TransactionEvent" | "MeterValues" | "NotifyEvent",
      "callerror" | "silence" | Record<string, unknown>
    >
  >;
  /** A CSMS that allows one open transaction per token: a second start is
   *  answered ConcurrentTx (the transaction stays open until its stop). */
  oneTransactionPerToken?: boolean;
  /** How the end of a transaction (StopTransaction, TransactionEvent Ended)
   *  is answered: a CALLRESULT (default), a CALLERROR, or not at all. */
  stopAnswer?: "callresult" | "callerror" | "silence";
  /** Refuse (401) every connection until this many attempts were made. */
  refuseFirstAttempts?: number;
  /** Actions this CSMS answers with a CALLERROR (InternalError) instead of
   *  its usual answer: a CSMS that fails to process them (#1213). */
  failActions?: readonly string[];
  /** Actions this CSMS answers with this CALLRESULT payload instead of its
   *  usual answer, valid or not (#1213). */
  answerWith?: Readonly<Record<string, unknown>>;
}): ScriptedCsms {
  let refuse = false;
  let refuseUntil = 0;
  let upgradeRequests = 0;
  const stops: unknown[] = [];
  const openByToken = new Map<string, string>();
  let nextTransactionId = 1;
  let concurrentRefusals = 0;
  const ended = (payload: unknown): boolean => {
    const p = payload as {
      transactionId?: number | string;
      eventType?: string;
      transactionInfo?: { transactionId?: string };
    };
    const id = String(p.transactionInfo?.transactionId ?? p.transactionId);
    for (const [token, tx] of openByToken) {
      if (tx === id) openByToken.delete(token);
    }
    stops.push(payload);
    return (
      options.stopAnswer === "callerror" || options.stopAnswer === "silence"
    );
  };
  const hookRequests: string[] = [];
  const callRequests: Array<{ action: string; payload: unknown }> = [];
  const transactionCalls: unknown[] = [];
  let latest: ServerWebSocket<unknown> | undefined;
  let nextCall = 1;
  const callStation = (action: string, payload: unknown): void => {
    latest?.send(JSON.stringify([2, `csms-${nextCall++}`, action, payload]));
  };
  let echoed = "";
  const echoedLog: string[] = [];
  const actions: string[][] = [];
  const bootPayloads: unknown[] = [];
  const closed: number[] = [];
  const attempts: number[] = [];
  const index = new WeakMap<ServerWebSocket<unknown>, number>();
  let connections = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req, srv) {
      const path = new URL(req.url).pathname;
      if (path === "/call" && options.callEndpoint) {
        const body = (await req.json()) as { action: string; payload: unknown };
        callRequests.push(body);
        callStation(body.action, body.payload);
        return new Response("ok");
      }
      if (path.startsWith("/hook/")) {
        const name = decodeURIComponent(path.slice("/hook/".length));
        hookRequests.push(name);
        const hook = options.hooks?.[name];
        if (!hook) return new Response("unknown hook", { status: 404 });
        callStation(hook.action, hook.payload);
        return new Response("ok");
      }
      const authorization = req.headers.get("authorization") ?? "";
      const decoded = authorization.startsWith("Basic ")
        ? Buffer.from(authorization.slice(6), "base64").toString("utf8")
        : "";
      echoed = `${authorization} ${decoded} ${req.headers.get("x-api-key") ?? ""}`;
      echoedLog.push(echoed);
      if (refuse || Date.now() < refuseUntil) {
        return new Response("refused", { status: 503 });
      }
      if (upgradeRequests++ < (options.refuseFirstAttempts ?? 0)) {
        return new Response("unauthorized", { status: 401 });
      }
      const protocol = options.ocpp201 ? "ocpp2.0.1" : "ocpp1.6";
      if (
        srv.upgrade(req, { headers: { "Sec-WebSocket-Protocol": protocol } })
      ) {
        return undefined;
      }
      return new Response("upgrade required", { status: 426 });
    },
    websocket: {
      open(ws) {
        const n = connections++;
        index.set(ws, n);
        latest = ws;
        actions[n] = [];
        attempts[n] = 0;
      },
      close(ws) {
        closed.push(index.get(ws) ?? -1);
        if (options.refuseReconnect) refuse = true;
        if (options.refuseAfterCloseMs) {
          refuseUntil = Date.now() + options.refuseAfterCloseMs;
        }
      },
      message(ws, raw) {
        const n = index.get(ws) ?? 0;
        const badAnswer = (
          script: BadAnswer | undefined,
          id: string,
        ): boolean => {
          if (!script) return false;
          switch (script.kind) {
            case "callerror":
              ws.send(
                JSON.stringify([
                  4,
                  script.id ?? id,
                  script.code,
                  "scripted",
                  {},
                ]),
              );
              if (script.closeAfterMs !== undefined) {
                const closeIt = () => ws.close(1008, "bad message");
                if (script.closeAfterMs === 0) closeIt();
                else setTimeout(closeIt, script.closeAfterMs);
              }
              break;
            case "callresult":
              ws.send(JSON.stringify([3, id, {}]));
              break;
            case "close":
              ws.close(1008, "bad message");
              break;
            case "silence":
              break;
          }
          return true;
        };
        let frame: unknown[];
        try {
          frame = JSON.parse(String(raw)) as unknown[];
        } catch {
          // A frame that is not JSON: only a scripted CSMS can read its id.
          badAnswer(options.badMessages?.malformed, "rpc-malformed-1");
          return;
        }
        if (frame[0] !== 2) return;
        const [, id, action, payload] = frame as [
          number,
          string,
          string,
          unknown,
        ];
        actions[n].push(action);
        if (options.failActions?.includes(action)) {
          ws.send(JSON.stringify([4, id, "InternalError", "scripted", {}]));
          return;
        }
        if (options.answerWith && action in options.answerWith) {
          ws.send(JSON.stringify([3, id, options.answerWith[action]]));
          return;
        }
        if (
          action === "NoSuchAction" &&
          badAnswer(options.badMessages?.unknownAction, id)
        ) {
          return;
        }
        if (
          action === "Authorize" &&
          (payload === null ||
            Object.keys(payload as Record<string, unknown>).length === 0) &&
          badAnswer(options.badMessages?.invalidPayload, id)
        ) {
          return;
        }
        const reply = (payload: unknown): void => {
          ws.send(JSON.stringify([3, id, payload]));
        };
        const now = new Date().toISOString();
        const scripted =
          action === "TransactionEvent" &&
          (payload as { eventType?: string }).eventType === "Ended"
            ? undefined
            : options.answers?.[
                action as "TransactionEvent" | "MeterValues" | "NotifyEvent"
              ];
        if (scripted === "callerror") {
          ws.send(JSON.stringify([4, id, "InternalError", "scripted", {}]));
          return;
        }
        if (scripted === "silence") return;
        if (scripted) {
          reply(scripted);
          return;
        }
        switch (action) {
          case "BootNotification": {
            bootPayloads.push(payload);
            const script = options.boot(n, attempts[n]++);
            if (script.status === "Error") {
              ws.send(JSON.stringify([4, id, "InternalError", "boom", {}]));
              return;
            }
            reply({
              status: script.status,
              ...(script.noInterval
                ? {}
                : { interval: script.interval ?? 300 }),
              currentTime: now,
            });
            if (options.sendAfterBoot) {
              const call = options.sendAfterBoot;
              setTimeout(() => callStation(call.action, call.payload), 50);
            }
            if (script.dropAfterMs !== undefined) {
              setTimeout(() => ws.close(1011, "csms down"), script.dropAfterMs);
            }
            return;
          }
          case "Heartbeat":
            reply({ currentTime: now });
            return;
          case "Authorize": {
            if (options.echoCredentials) {
              ws.send(
                JSON.stringify([
                  4,
                  id,
                  "SecurityError",
                  `denied for ${echoed} <script>alert(1)</script> ]]> &amp;`,
                  {},
                ]),
              );
              return;
            }
            const token = ((payload as { idTag?: string } | undefined)?.idTag ??
              (payload as { idToken?: { idToken?: string } } | undefined)
                ?.idToken?.idToken) as string;
            const status =
              options.authorizeByToken?.[token] ??
              options.authorizeStatus ??
              "Accepted";
            reply(
              options.ocpp201
                ? { idTokenInfo: { status } }
                : { idTagInfo: { status } },
            );
            return;
          }
          case "StartTransaction": {
            transactionCalls.push(payload);
            if (options.oneTransactionPerToken) {
              const token = String((payload as { idTag?: string }).idTag);
              const id = nextTransactionId++;
              if (openByToken.has(token)) {
                concurrentRefusals++;
                reply({
                  transactionId: id,
                  idTagInfo: { status: "ConcurrentTx" },
                });
              } else {
                openByToken.set(token, String(id));
                reply({ transactionId: id, idTagInfo: { status: "Accepted" } });
              }
              return;
            }
            if (options.startTransactionDelayMs) {
              setTimeout(
                () =>
                  reply({
                    transactionId: 1,
                    idTagInfo: { status: "Accepted" },
                  }),
                options.startTransactionDelayMs,
              );
              return;
            }
            reply({ transactionId: 1, idTagInfo: { status: "Accepted" } });
            return;
          }
          case "StopTransaction":
            if (ended(payload)) {
              if (options.stopAnswer === "callerror") {
                ws.send(
                  JSON.stringify([4, id, "InternalError", "scripted", {}]),
                );
              }
              return;
            }
            reply({});
            return;
          case "DataTransfer":
            if (options.dataTransferAnswer === "callerror") {
              ws.send(
                JSON.stringify([4, id, "NotImplemented", "scripted", {}]),
              );
            } else {
              reply(options.dataTransferAnswer ?? {});
            }
            return;
          case "TransactionEvent": {
            transactionCalls.push(payload);
            const ev = payload as {
              eventType?: string;
              transactionInfo?: { transactionId?: string };
              idToken?: { idToken?: string };
            };
            if (ev.eventType === "Ended") {
              if (ended(payload)) {
                if (options.stopAnswer === "callerror") {
                  ws.send(
                    JSON.stringify([4, id, "InternalError", "scripted", {}]),
                  );
                }
                return;
              }
              reply({});
              return;
            }
            if (options.oneTransactionPerToken && ev.eventType === "Started") {
              const token = String(ev.idToken?.idToken);
              const tx = String(ev.transactionInfo?.transactionId);
              if (openByToken.has(token)) {
                concurrentRefusals++;
                reply({ idTokenInfo: { status: "ConcurrentTx" } });
              } else {
                openByToken.set(token, tx);
                reply({ idTokenInfo: { status: "Accepted" } });
              }
              return;
            }
            // E01.FR.12: an event that carries an idToken is answered with the
            // authorization status of that token.
            if (ev.idToken?.idToken !== undefined) {
              const status =
                options.authorizeByToken?.[ev.idToken.idToken] ??
                options.authorizeStatus ??
                "Accepted";
              reply({ idTokenInfo: { status } });
              return;
            }
            reply({});
            return;
          }
          default:
            reply({});
        }
      },
    },
  });
  return {
    url: server.url.toString().replace(/^http/, "ws"),
    actions,
    closed,
    bootPayloads,
    echoed: echoedLog,
    callStation,
    hookRequests,
    callRequests,
    transactionCalls,
    stops,
    get concurrentRefusals() {
      return concurrentRefusals;
    },
    stop: () => void server.stop(true),
  };
}
