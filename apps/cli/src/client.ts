import type {
  ConnectionProbeResult,
  EventEnvelope,
  Params,
} from "@ocpp-cp-simulator/contracts/index";
import { RemoteChargePointService } from "@ocpp-cp-simulator/client/remote/RemoteChargePointService";
import { toJsonResponse } from "./output";
import type { JsonCommand } from "./types";
import type { SerializedLogLine } from "@ocpp-cp-simulator/trace/logEntryToTrace";

export interface ClientLocation {
  readonly httpUrl: string;
  /** Basic Auth credentials to send to a daemon started with
   *  `--web-console-basic-auth-*`. Null/omitted = no socket handshake auth
   *  (the daemon must then be running without the auth gate). */
  readonly basicAuth?: {
    readonly username: string;
    readonly password: string;
  } | null;
}

export async function sendCommand(
  loc: ClientLocation,
  cpId: string,
  jsonStr: string,
): Promise<void> {
  let cmd: JsonCommand;
  try {
    cmd = JSON.parse(jsonStr) as JsonCommand;
  } catch {
    process.stderr.write("Error: --send value must be valid JSON\n");
    process.exit(1);
  }
  if (!isJsonCommand(cmd)) {
    process.stdout.write(
      `${JSON.stringify(toJsonResponse(null, false, "Invalid JsonCommand"))}\n`,
    );
    return;
  }

  const service = createRemoteService(loc);
  try {
    const ack = await service.runRawRpc(cmd.command, cmd.params ?? {}, cpId);
    const id = cmd.id ?? null;
    if (ack.ok) {
      process.stdout.write(
        `${JSON.stringify(toJsonResponse(id, true, ack.result))}\n`,
      );
    } else {
      process.stdout.write(
        `${JSON.stringify(toJsonResponse(id, false, ack.error.message))}\n`,
      );
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(`Error: ${formatSocketError(err, loc)}\n`);
    process.exitCode = 1;
  } finally {
    service.dispose();
  }
}

/**
 * Fetch a charge point's stored log entries from a running daemon
 * (`logs.get`), for callers that need the data rather than a printed line —
 * `analyze --from-daemon` turns them into a trace via
 * {@link logLinesToTrace}.
 *
 * Unlike {@link sendCommand} this throws instead of writing to stdout/stderr
 * and setting `process.exitCode`, so the caller decides how a failure is
 * reported. Entries the daemon returns in an unexpected shape are dropped
 * rather than failing the whole fetch: the log store is append-only history
 * from possibly-older daemon versions, and one odd row should not cost the
 * operator the rest of the trace.
 */
export async function fetchStoredLogs(
  loc: ClientLocation,
  cpId: string,
): Promise<SerializedLogLine[]> {
  const service = createRemoteService(loc);
  try {
    const ack = await service.runRawRpc("logs.get", { cpId }, cpId);
    if (!ack.ok) {
      throw new Error(`daemon rejected logs.get: ${ack.error.message}`);
    }
    if (!Array.isArray(ack.result)) {
      throw new Error("daemon returned a non-array result for logs.get");
    }
    return ack.result.filter(isSerializedLogLine);
  } catch (err) {
    throw new Error(formatSocketError(err, loc), { cause: err });
  } finally {
    service.dispose();
  }
}

/**
 * `cp.probe` on a running daemon (#1132): the check runs from the daemon's
 * network. Throws when the daemon cannot be reached or refuses the params; a
 * refused CSMS connection is the returned verdict.
 */
export async function probeViaDaemon(
  loc: ClientLocation,
  params: Params<"cp.probe">,
): Promise<ConnectionProbeResult> {
  const service = createRemoteService(loc);
  try {
    const ack = await service.runRawRpc("cp.probe", params);
    if (!ack.ok) {
      throw new Error(
        `daemon rejected cp.probe: ${ack.error.message || ack.error.code}`,
      );
    }
    return ack.result as ConnectionProbeResult;
  } catch (err) {
    throw new Error(formatSocketError(err, loc), { cause: err });
  } finally {
    service.dispose();
  }
}

/**
 * One RPC on a running daemon, for the subcommands that have no charge point
 * of their own (`cp snapshot ...`, #1085). Throws with the daemon's message
 * when it refuses.
 */
export async function callViaDaemon(
  loc: ClientLocation,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const service = createRemoteService(loc);
  try {
    const ack = await service.runRawRpc(method, params);
    if (!ack.ok) {
      throw new Error(
        `daemon rejected ${method}: ${ack.error.message || ack.error.code}`,
      );
    }
    return ack.result;
  } catch (err) {
    throw new Error(formatSocketError(err, loc), { cause: err });
  } finally {
    service.dispose();
  }
}

function isSerializedLogLine(value: unknown): value is SerializedLogLine {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.timestamp === "string" && typeof entry.message === "string"
  );
}

export async function stopDaemon(loc: ClientLocation): Promise<void> {
  const service = createRemoteService(loc);
  try {
    const ack = await service.runRawRpc("server.shutdown", {});
    if (ack.ok) {
      process.stdout.write("Server stopped.\n");
    } else {
      process.stderr.write(`Error: ${ack.error.message}\n`);
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(`Error: ${formatSocketError(err, loc)}\n`);
    process.exitCode = 1;
  } finally {
    service.dispose();
  }
}

export async function subscribeEvents(
  loc: ClientLocation,
  cpId: string | null,
): Promise<void> {
  const service = createRemoteService(loc);
  const scope = cpId ?? "*";
  let subscribed = false;

  await new Promise<void>((resolve) => {
    let done = false;
    let unsubscribeConnection = () => {};

    const finish = () => {
      if (done) return;
      done = true;
      cleanupSignals();
      unsubscribeConnection();
      service.dispose();
      resolve();
    };

    const close = () => {
      finish();
    };
    const cleanupSignals = () => {
      process.off("SIGINT", close);
      process.off("SIGTERM", close);
    };

    process.on("SIGINT", close);
    process.on("SIGTERM", close);

    unsubscribeConnection = service.onConnectionChange((state) => {
      if (state === "disconnected" && subscribed) {
        finish();
      }
    });

    void service
      .subscribeRawEvents(scope, (event: EventEnvelope) => {
        if (done) return;
        process.stdout.write(`${JSON.stringify(event)}\n`);
      })
      .then(
        () => {
          if (done) return;
          subscribed = true;
          process.stderr.write(
            `[client] Subscribed to ${loc.httpUrl} (${scope})\n`,
          );
        },
        (err) => {
          if (done) return;
          process.stderr.write(`Error: ${formatSocketError(err, loc)}\n`);
          process.exitCode = 1;
          finish();
        },
      );
  });
}

function isJsonCommand(value: unknown): value is JsonCommand {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { command?: unknown }).command === "string"
  );
}

function createRemoteService(loc: ClientLocation): RemoteChargePointService {
  return new RemoteChargePointService(loc.httpUrl, {
    basicAuth: loc.basicAuth ?? null,
  });
}

function formatSocketError(err: unknown, loc: ClientLocation): string {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("xhr poll error") || message.includes("ECONNREFUSED")) {
    return `Cannot connect to ${loc.httpUrl}`;
  }
  return message;
}
