import { readFileSync, writeFileSync } from "node:fs";
import { callViaDaemon } from "../client";
import { resolveClientLocation } from "../clientLocation";

const VALUE_FLAGS = new Set([
  "--cp-id",
  "--out",
  "--file",
  "--http-url",
  "--http-basic-auth-user",
  "--http-basic-auth-pass",
]);
const SWITCHES = new Set([
  "--include-secrets",
  "--replace",
  "--keep-open-session",
  "--keep-waiting-messages",
  "--keep-reservations",
  "--keep-charging-profiles",
  "--keep-connection",
]);

/**
 * `ocpp-cp-sim cp snapshot export|import` (#1085), a client of a daemon
 * started with `--state-db`:
 *
 *   cp snapshot export --cp-id <id> [--out <file>] [--include-secrets]
 *   cp snapshot import --cp-id <id> --file <file> [--replace]
 *       [--keep-open-session] [--keep-waiting-messages]
 *       [--keep-reservations] [--keep-charging-profiles] [--keep-connection]
 *
 * `export` writes the snapshot file to `--out`, or to stdout. `import` writes
 * a file into an existing, disconnected station; it prints what was left out.
 * Exit status: 0 on success, 1 otherwise, with the daemon's reason on stderr
 * and nothing changed.
 */
export async function runCpSnapshotCommand(argv: string[]): Promise<number> {
  const [verb, ...rest] = argv;
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    if (SWITCHES.has(flag)) {
      switches.add(flag);
    } else if (VALUE_FLAGS.has(flag) && rest[i + 1] !== undefined) {
      values.set(flag, rest[++i]!);
    } else {
      return fail(`unknown or incomplete option ${flag}`);
    }
  }
  if (verb !== "export" && verb !== "import") {
    return fail("usage: cp snapshot export|import (see --help)");
  }
  const cpId = values.get("--cp-id");
  if (!cpId) return fail(`cp snapshot ${verb} needs --cp-id`);
  const user = values.get("--http-basic-auth-user");
  const pass = values.get("--http-basic-auth-pass");
  const { location } = resolveClientLocation({
    httpUrl: values.get("--http-url") ?? null,
    httpBasicAuth: user && pass ? { username: user, password: pass } : null,
    httpHost: "127.0.0.1",
    httpPort: null,
    basicAuth: null,
  });
  try {
    if (verb === "export") {
      const { file } = (await callViaDaemon(location, "cp.snapshot.export", {
        cpId,
        ...(switches.has("--include-secrets") ? { includeSecrets: true } : {}),
      })) as { file: Record<string, unknown> };
      const text = `${JSON.stringify(file, null, 2)}\n`;
      const out = values.get("--out");
      if (out) writeFileSync(out, text);
      else process.stdout.write(text);
      process.stderr.write(
        exportNotice(file, switches.has("--include-secrets")),
      );
      return 0;
    }
    const path = values.get("--file");
    if (!path) return fail("cp snapshot import needs --file");
    let file: unknown;
    try {
      file = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      return fail(
        `cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (typeof file !== "object" || file === null || Array.isArray(file)) {
      return fail(`${path} is not a snapshot file`);
    }
    const report = (await callViaDaemon(location, "cp.snapshot.import", {
      cpId,
      file: file as Record<string, unknown>,
      ...(switches.has("--replace") ? { replace: true } : {}),
      ...(switches.has("--keep-open-session") ? { keepOpenSession: true } : {}),
      ...(switches.has("--keep-waiting-messages")
        ? { keepWaitingMessages: true }
        : {}),
      ...(switches.has("--keep-reservations")
        ? { keepReservations: true }
        : {}),
      ...(switches.has("--keep-charging-profiles")
        ? { keepChargingProfiles: true }
        : {}),
      ...(switches.has("--keep-connection") ? { keepConnection: true } : {}),
    })) as {
      missingSecrets: string[];
      notRestored: string[];
      droppedOpenSessions: number[];
      appliedAvailability: number[];
      droppedMessages: number;
      lapsedReservations: number;
      droppedProfiles: number;
    };
    process.stdout.write(
      `imported into ${cpId}; ${
        switches.has("--keep-connection") &&
        !report.notRestored.includes("connection")
          ? "it goes on with the connection of the file"
          : "it is disconnected"
      }\n`,
    );
    const left = [
      report.missingSecrets.length > 0 &&
        `secrets not in the file (the station has none of them now): ${report.missingSecrets.join(", ")}`,
      report.droppedOpenSessions.length > 0 &&
        `open transactions dropped on connectors ${report.droppedOpenSessions.join(", ")} (--keep-open-session keeps them)`,
      report.appliedAvailability.length > 0 &&
        `an availability change scheduled for the end of a dropped transaction took effect at once on connectors ${report.appliedAvailability.join(", ")}`,
      report.droppedMessages > 0 &&
        `${report.droppedMessages} waiting messages dropped (--keep-waiting-messages keeps them)`,
      report.lapsedReservations > 0 &&
        `${report.lapsedReservations} kept reservations had lapsed and are gone`,
      report.droppedProfiles > 0 &&
        `${report.droppedProfiles} charging profiles left out (over, or a TxProfile whose session is not restored)`,
      report.notRestored.length > 0 &&
        `not restored, as after a restart: ${report.notRestored.join(", ")}`,
    ].filter((line): line is string => line !== false);
    for (const line of left) process.stderr.write(`note: ${line}\n`);
    return 0;
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

/** What the file holds that the reader may not expect to be there. */
function exportNotice(
  file: Record<string, unknown>,
  includeSecrets: boolean,
): string {
  const identifying = Array.isArray(file.identifying)
    ? (file.identifying as string[]).join("; ")
    : "";
  return (
    `note: ${includeSecrets ? "secrets ARE in this file" : "secrets are left out"}; ` +
    `idTags are always in it (${identifying})\n`
  );
}

function fail(message: string): number {
  process.stderr.write(`Error: ${message}\n`);
  return 1;
}
