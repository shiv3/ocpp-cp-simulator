import * as fs from "node:fs";
import {
  ROLE_PRESETS,
  type RolePreset,
} from "@ocpp-cp-simulator/contracts/controlPlaneAccess";
import type {
  BasicAuthUser,
  WebConsoleBasicAuth,
} from "../server/basicAuthUsers";

const FLAG = "--web-console-basic-auth-users-file";

/**
 * The gate of the `--web-console-basic-auth-user/pass` pair (`flags`, `null`
 * without one) with the users of the file added: a JSON list of `{ username,
 * password, role }`. Exits on a file that cannot be used. The message names the
 * entry and never what is in it.
 */
export function withUsersFile(
  flags: BasicAuthUser | null,
  path: string,
): WebConsoleBasicAuth | null {
  if (path === "") return flags;
  const users = readUsers(path);
  const [first, ...others] = flags ? [flags, ...users] : users;
  const names = [first, ...others].map((user) => user.username);
  if (new Set(names).size < names.length) fail("names a user twice");
  return others.length > 0 ? { ...first, others } : first;
}

function readUsers(path: string): [BasicAuthUser, ...BasicAuthUser[]] {
  let text: string;
  try {
    text = fs.readFileSync(path, "utf8");
  } catch (err) {
    fail(`cannot be read: ${(err as NodeJS.ErrnoException).code ?? "error"}`);
  }
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    // The parser's own message may quote the file.
    fail("is not JSON");
  }
  if (!Array.isArray(list) || list.length === 0) {
    fail("must be a JSON list of { username, password, role }");
  }
  return list.map(readUser) as [BasicAuthUser, ...BasicAuthUser[]];
}

function readUser(entry: unknown, index: number): BasicAuthUser {
  const { username, password, role } = (entry ?? {}) as Record<string, unknown>;
  const where = `entry ${index + 1}`;
  // RFC 7617: a user name with a colon cannot be sent.
  if (typeof username !== "string" || !/^[^:]+$/.test(username)) {
    fail(`${where}: username must be a text without a colon`);
  }
  if (typeof password !== "string" || password === "") {
    fail(`${where}: password must be a text that is not empty`);
  }
  if (typeof role !== "string" || !Object.hasOwn(ROLE_PRESETS, role)) {
    fail(
      `${where}: role must be one of ${Object.keys(ROLE_PRESETS).join(", ")}`,
    );
  }
  return { username, password, role: role as RolePreset };
}

function fail(problem: string): never {
  process.stderr.write(`Error: the file of ${FLAG} ${problem}\n`);
  process.exit(1);
}
