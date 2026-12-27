import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withUsersFile } from "../cli/basicAuthUsersFile";
import { parseArgs } from "../cli/parseArgs";

const VIEWER = { username: "guest", password: "see-only", role: "viewer" };
const ADMIN = { username: "driver", password: "does-all", role: "admin" };

describe("--web-console-basic-auth-users-file", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "users-file-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const file = (text: string): string => {
    const path = join(dir, "users.json");
    writeFileSync(path, text);
    return path;
  };

  function refusal(run: () => unknown): string {
    let stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    expect(run).toThrow("exit 1");
    return stderr;
  }

  it("alone is the gate, and opens a non-loopback bind", () => {
    const options = parseArgs([
      "bun",
      "apps/cli/src/main.ts",
      "--daemon",
      "--http-host",
      "0.0.0.0",
      "--web-console-basic-auth-users-file",
      file(JSON.stringify([ADMIN, VIEWER])),
    ]);
    expect(options.webConsoleBasicAuth).toEqual({ ...ADMIN, others: [VIEWER] });
  });

  it("adds its users to the one of the flags", () => {
    const flags = { username: "ops", password: "secret" };
    expect(withUsersFile(flags, file(JSON.stringify([VIEWER])))).toEqual({
      ...flags,
      others: [VIEWER],
    });
    expect(withUsersFile(flags, "")).toBe(flags);
  });

  it("refuses a user it has twice, the one of the flags included", () => {
    const flags = { username: "guest", password: "secret" };
    const path = file(JSON.stringify([VIEWER]));
    expect(refusal(() => withUsersFile(flags, path))).toContain("twice");
  });

  it.each([
    ["not JSON", '[{"username":"guest","password":"see-only"', "is not JSON"],
    ["an empty list", "[]", "must be a JSON list"],
    ["no list", JSON.stringify(VIEWER), "must be a JSON list"],
    [
      "no role",
      '[{"username":"guest","password":"see-only"}]',
      "entry 1: role",
    ],
    [
      "an unknown role",
      JSON.stringify([ADMIN, { ...VIEWER, role: "see-only" }]),
      "entry 2: role",
    ],
    [
      "a colon",
      JSON.stringify([{ ...VIEWER, username: "see-only:x" }]),
      "entry 1: username",
    ],
    [
      "an empty password",
      JSON.stringify([{ ...VIEWER, password: "" }]),
      "entry 1: password",
    ],
  ])(
    "refuses %s without repeating what is in the file",
    (_name, text, said) => {
      const message = refusal(() => withUsersFile(null, file(text)));
      expect(message).toContain(said);
      expect(message).not.toContain("see-only");
    },
  );

  it("refuses a file that is not there", () => {
    expect(refusal(() => withUsersFile(null, join(dir, "none")))).toContain(
      "cannot be read: ENOENT",
    );
  });
});
