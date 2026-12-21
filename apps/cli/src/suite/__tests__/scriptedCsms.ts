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
  /** Refuse (401) every connection until this many attempts were made. */
  refuseFirstAttempts?: number;
}): ScriptedCsms {
  let refuse = false;
  let refuseUntil = 0;
  let upgradeRequests = 0;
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
            const status = options.authorizeStatus ?? "Accepted";
            reply(
              options.ocpp201
                ? { idTokenInfo: { status } }
                : { idTagInfo: { status } },
            );
            return;
          }
          case "StartTransaction":
            transactionCalls.push(payload);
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
          case "TransactionEvent":
            transactionCalls.push(payload);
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
    stop: () => void server.stop(true),
  };
}
