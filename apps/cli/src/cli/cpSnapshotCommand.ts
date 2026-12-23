import { readFileSync, writeFileSync } from "node:fs";
import { callViaDaemon } from "../client";
import { resolveClientLocation } from "../clientLocation";
import { DEFAULT_HTTP_PORT } from "../server/constants";

const FLAGS_WITH_VALUE = new Set([
  "--cp-id",
  "--out",
  "--authorization-key",
  "--file",
  "--http-url",
  "--http-basic-auth-user",
  "--http-basic-auth-pass",
]);

/**
 * `ocpp-cp-sim cp snapshot export|restore` (#1085), a client of a running
 * daemon started with `--state-db`:
 *
 *   cp snapshot export --cp-id <id> [--out <file>] [--http-url <url>]
 *   cp snapshot restore --file <file> [--cp-id <new id>] [--authorization-key <key>] [--http-url <url>]
 *
 * `export` writes the snapshot JSON to `--out`, or to stdout. `restore` makes a
 * NEW charge point from it (under `--cp-id`, default the snapshot's own id); it
 * stays disconnected. Exit status: 0 on success, 1 otherwise, with the
 * daemon's reason on stderr and nothing changed.
 */
export async function runCpSnapshotCommand(argv: string[]): Promise<number> {
  const [verb, ...rest] = argv;
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]!;
    const value = rest[i + 1];
    if (!FLAGS_WITH_VALUE.has(flag) || value === undefined) {
      return fail(`unknown or incomplete option ${flag}`);
    }
    flags.set(flag, value);
    i++;
  }
  if (verb !== "export" && verb !== "restore") {
    return fail("usage: cp snapshot export|restore (see --help)");
  }
  const user = flags.get("--http-basic-auth-user");
  const pass = flags.get("--http-basic-auth-pass");
  const { location } = resolveClientLocation({
    httpUrl: flags.get("--http-url") ?? null,
    httpBasicAuth: user && pass ? { username: user, password: pass } : null,
    httpHost: "127.0.0.1",
    httpPort: flags.has("--http-url") ? null : DEFAULT_HTTP_PORT,
    basicAuth: null,
  });
  try {
    if (verb === "export") {
      const cpId = flags.get("--cp-id");
      if (!cpId) return fail("cp snapshot export needs --cp-id");
      const result = (await callViaDaemon(location, "cp.snapshot.export", {
        cpId,
      })) as { snapshot: unknown };
      const text = `${JSON.stringify(result.snapshot, null, 2)}\n`;
      const out = flags.get("--out");
      if (out) writeFileSync(out, text);
      else process.stdout.write(text);
      return 0;
    }
    const file = flags.get("--file");
    if (!file) return fail("cp snapshot restore needs --file");
    let snapshot: unknown;
    try {
      snapshot = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      return fail(
        `cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (
      typeof snapshot !== "object" ||
      snapshot === null ||
      Array.isArray(snapshot)
    ) {
      return fail(`${file} is not a snapshot document`);
    }
    const cpId = flags.get("--cp-id");
    const authorizationKey = flags.get("--authorization-key");
    const result = (await callViaDaemon(location, "cp.snapshot.restore", {
      snapshot,
      ...(cpId ? { cpId } : {}),
      ...(authorizationKey ? { credentials: { authorizationKey } } : {}),
    })) as { cpId: string; rows: number };
    process.stdout.write(
      `restored ${result.cpId} (${result.rows} rows); it is disconnected\n`,
    );
    return 0;
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

function fail(message: string): number {
  process.stderr.write(`Error: ${message}\n`);
  return 1;
}
