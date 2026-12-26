// A small CSMS for the trace replay end-to-end tests (#1618): answers the
// way the TCK stub does, lets a test change single answers, and can speak
// first (a CSMS-initiated CALL after a given station CALL).
import { LOOPBACK, tcpPort } from "@ocpp-cp-simulator/core/test/bunServe";

type Payload = Record<string, unknown>;

export interface ScriptedCsmsOptions {
  readonly subprotocol: "ocpp1.6" | "ocpp2.0.1";
  /** Replaces the default answer of an action. */
  readonly answers?: Readonly<Record<string, (payload: Payload) => unknown>>;
  /** CSMS CALLs to send right after the answer to a station CALL. */
  readonly after?: Readonly<
    Record<string, ReadonlyArray<{ action: string; payload: Payload }>>
  >;
  /** Answers an action with a CALLERROR instead of a CALLRESULT. */
  readonly callErrors?: Readonly<
    Record<string, { code: string; description: string; details?: unknown }>
  >;
  readonly transactionId?: number;
  /** Refuse the upgrade (401) unless this Basic Auth is presented. */
  readonly basicAuth?: { readonly user: string; readonly pass: string };
}

export interface ScriptedCsms {
  readonly url: string;
  /** Every raw text frame the station sent. */
  readonly frames: string[];
  /** The `[type, id, action, payload]` CALLs the station sent, parsed. */
  calls(): Array<{ id: string; action: string; payload: Payload }>;
  /** The paths the station connected to. */
  readonly paths: string[];
  stop(): Promise<void>;
}

function defaultAnswer(
  action: string,
  v201: boolean,
  transactionId: number,
): unknown {
  switch (action) {
    case "BootNotification":
      return {
        status: "Accepted",
        currentTime: new Date().toISOString(),
        interval: 300,
      };
    case "Heartbeat":
      return { currentTime: new Date().toISOString() };
    case "Authorize":
      return v201
        ? { idTokenInfo: { status: "Accepted" } }
        : { idTagInfo: { status: "Accepted" } };
    case "StartTransaction":
      return { transactionId, idTagInfo: { status: "Accepted" } };
    case "StopTransaction":
      return { idTagInfo: { status: "Accepted" } };
    default:
      return {};
  }
}

export function startScriptedCsms(options: ScriptedCsmsOptions): ScriptedCsms {
  const frames: string[] = [];
  const paths: string[] = [];
  let nextCsmsId = 1;
  const server = Bun.serve({
    port: 0,
    hostname: LOOPBACK,
    fetch(req, srv) {
      paths.push(new URL(req.url).pathname);
      if (options.basicAuth) {
        const expected = `Basic ${btoa(`${options.basicAuth.user}:${options.basicAuth.pass}`)}`;
        if (req.headers.get("authorization") !== expected)
          return new Response("unauthorized", { status: 401 });
      }
      return srv.upgrade(req, {
        headers: { "Sec-WebSocket-Protocol": options.subprotocol },
      })
        ? undefined
        : new Response("expected websocket upgrade", { status: 426 });
    },
    websocket: {
      message(ws, message) {
        const raw = String(message);
        frames.push(raw);
        const frame = JSON.parse(raw) as unknown[];
        if (frame[0] !== 2) return;
        const action = String(frame[2]);
        const payload = (frame[3] ?? {}) as Payload;
        const failure = options.callErrors?.[action];
        const answer = failure
          ? undefined
          : (options.answers?.[action]?.(payload) ??
            defaultAnswer(
              action,
              options.subprotocol === "ocpp2.0.1",
              options.transactionId ?? 42,
            ));
        ws.send(
          JSON.stringify(
            failure
              ? [
                  4,
                  frame[1],
                  failure.code,
                  failure.description,
                  failure.details ?? {},
                ]
              : [3, frame[1], answer],
          ),
        );
        for (const call of options.after?.[action] ?? [])
          ws.send(
            JSON.stringify([
              2,
              `csms-${nextCsmsId++}`,
              call.action,
              call.payload,
            ]),
          );
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${tcpPort(server)}/ocpp`,
    frames,
    paths,
    calls: () =>
      frames.flatMap((raw) => {
        const f = JSON.parse(raw) as unknown[];
        return f[0] === 2
          ? [
              {
                id: String(f[1]),
                action: String(f[2]),
                payload: (f[3] ?? {}) as Payload,
              },
            ]
          : [];
      }),
    stop: async () => {
      await server.stop(true);
    },
  };
}
