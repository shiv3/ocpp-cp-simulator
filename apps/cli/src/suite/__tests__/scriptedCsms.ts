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
  stop(): void;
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
  /** Sent to the station right after it has been answered BootNotification. */
  sendAfterBoot?: { action: string; payload: unknown };
}): ScriptedCsms {
  const hookRequests: string[] = [];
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
    fetch(req, srv) {
      const path = new URL(req.url).pathname;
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
      },
      message(ws, raw) {
        const n = index.get(ws) ?? 0;
        const frame = JSON.parse(String(raw)) as unknown[];
        if (frame[0] !== 2) return;
        const [, id, action, payload] = frame as [
          number,
          string,
          string,
          unknown,
        ];
        actions[n].push(action);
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
            reply({ transactionId: 1, idTagInfo: { status: "Accepted" } });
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
    stop: () => void server.stop(true),
  };
}
