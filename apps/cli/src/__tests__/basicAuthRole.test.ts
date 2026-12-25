import { afterEach, describe, expect, it, vi } from "vitest";

import { parseBasicAuthRole } from "../cli/basicAuthRole";
import { parseArgs } from "../cli/parseArgs";

// #979: `--web-console-basic-auth-role` narrows the shared credential's
// principal. Without the flag nothing changes (null = every permission).
describe("--web-console-basic-auth-role", () => {
  afterEach(() => vi.restoreAllMocks());

  function exits(run: () => unknown): string {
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

  it("is absent by default", () => {
    expect(parseBasicAuthRole("", true)).toBeNull();
    expect(parseBasicAuthRole("", false)).toBeNull();
  });

  it("accepts every preset", () => {
    for (const role of ["viewer", "operator", "editor", "admin"]) {
      expect(parseBasicAuthRole(role, true)).toBe(role);
    }
  });

  it("refuses an unknown role", () => {
    expect(exits(() => parseBasicAuthRole("root", true))).toContain(
      "must be one of viewer, operator, editor, admin",
    );
  });

  it("refuses the flag without Basic Auth", () => {
    expect(exits(() => parseBasicAuthRole("viewer", false))).toContain(
      "needs --web-console-basic-auth-user",
    );
  });

  it("lands on the daemon's Basic Auth options", () => {
    const options = parseArgs([
      "bun",
      "apps/cli/src/main.ts",
      "--daemon",
      "--web-console-basic-auth-user",
      "ops",
      "--web-console-basic-auth-pass",
      "secret",
      "--web-console-basic-auth-role",
      "viewer",
    ]);
    expect(options.webConsoleBasicAuth).toEqual({
      username: "ops",
      password: "secret",
      role: "viewer",
    });
  });

  it("leaves the options as before without the flag", () => {
    const options = parseArgs([
      "bun",
      "apps/cli/src/main.ts",
      "--daemon",
      "--web-console-basic-auth-user",
      "ops",
      "--web-console-basic-auth-pass",
      "secret",
    ]);
    expect(options.webConsoleBasicAuth).toEqual({
      username: "ops",
      password: "secret",
    });
  });
});
