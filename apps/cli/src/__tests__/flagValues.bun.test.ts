import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isLoopbackHost,
  parseSecurityProfile,
  readPemFile,
  requireFlagValue,
  requireNumberFlag,
} from "../cli/flagValues";
import { tlsKeyPermissionWarning } from "../tlsKeyPermissions";

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

let stderr = "";
const real = { exit: process.exit, write: process.stderr.write };

beforeEach(() => {
  stderr = "";
  process.exit = ((code?: number) => {
    throw new Exit(code ?? 0);
  }) as typeof process.exit;
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
});
afterEach(() => {
  process.exit = real.exit;
  process.stderr.write = real.write;
});

/** Runs fn expecting the process to exit; returns the exit code. */
function exitCodeOf(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    if (err instanceof Exit) return err.code;
    throw err;
  }
  throw new Error("expected the process to exit");
}

describe("requireFlagValue", () => {
  it("returns the value", () => {
    expect(requireFlagValue("--cp-id", "CP1")).toBe("CP1");
  });
  it.each([[undefined], [""], ["--next-flag"]])(
    "exits 1 naming the flag when the value is %p",
    (value) => {
      expect(exitCodeOf(() => requireFlagValue("--cp-id", value))).toBe(1);
      expect(stderr).toBe("Error: --cp-id requires a value\n");
    },
  );
  it("accepts a value that starts with a single dash", () => {
    expect(requireFlagValue("--x", "-5")).toBe("-5");
  });
});

describe("requireNumberFlag", () => {
  it("parses integers and decimals", () => {
    expect(requireNumberFlag("--n", "12", { min: 0 })).toBe(12);
    expect(requireNumberFlag("--n", "0.25", { min: 0 })).toBe(0.25);
  });
  it("allows -1 where the minimum is -1 (unlimited)", () => {
    expect(requireNumberFlag("--n", "-1", { min: -1, integer: true })).toBe(-1);
  });
  it.each([
    ["abc", { min: 0 }],
    ["", { min: 0 }],
    ["1e3", { min: 0 }],
    ["0x10", { min: 0 }],
    [" 5", { min: 0 }],
    ["5.", { min: 0 }],
    [".5", { min: 0 }],
    ["Infinity", { min: 0 }],
    ["-1", { min: 0 }],
    ["1.5", { min: 0, integer: true }],
  ])("%p is refused with exit 1", (value, opts) => {
    expect(exitCodeOf(() => requireNumberFlag("--n", value, opts))).toBe(1);
  });
  it("the message names the flag, the constraint and the offending text", () => {
    exitCodeOf(() =>
      requireNumberFlag("--n", "2.5", { min: 1, integer: true }),
    );
    expect(stderr).toBe('Error: --n must be an integer >= 1, got "2.5"\n');
    stderr = "";
    exitCodeOf(() => requireNumberFlag("--n", "x", { min: 0 }));
    expect(stderr).toBe('Error: --n must be a number >= 0, got "x"\n');
  });
  it("a missing value is the generic requires-a-value error", () => {
    exitCodeOf(() => requireNumberFlag("--n", undefined, { min: 0 }));
    expect(stderr).toBe("Error: --n requires a value\n");
  });
});

describe("parseSecurityProfile", () => {
  it.each(["0", "1", "2", "3"])("accepts %s", (v) => {
    expect(parseSecurityProfile(v)).toBe(Number(v) as 0 | 1 | 2 | 3);
  });
  it.each([[undefined], ["4"], ["-1"], ["01"], ["two"], [""]])(
    "refuses %p with exit 1",
    (v) => {
      expect(exitCodeOf(() => parseSecurityProfile(v))).toBe(1);
      expect(stderr).toBe(
        "Error: --security-profile must be one of 0, 1, 2, 3\n",
      );
    },
  );
});

describe("readPemFile", () => {
  it("reads the file as text and exits 1 with the path when it cannot", () => {
    const dir = mkdtempSync(join(tmpdir(), "pem-"));
    try {
      const file = join(dir, "ca.pem");
      writeFileSync(file, "-----BEGIN CERTIFICATE-----\n");
      expect(readPemFile("--tls-ca", file)).toBe(
        "-----BEGIN CERTIFICATE-----\n",
      );
      const missing = join(dir, "none.pem");
      expect(exitCodeOf(() => readPemFile("--tls-ca", missing))).toBe(1);
      expect(stderr).toContain(`failed to read --tls-ca file '${missing}'`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("isLoopbackHost", () => {
  it.each([
    "localhost",
    "LOCALHOST",
    " localhost ",
    "127.0.0.1",
    "127.1.2.3",
    "::1",
    "[::1]",
  ])("%p is loopback", (h) => {
    expect(isLoopbackHost(h)).toBe(true);
  });
  it.each(["0.0.0.0", "10.0.0.1", "example.com", "::", "128.0.0.1", ""])(
    "%p is not loopback",
    (h) => {
      expect(isLoopbackHost(h)).toBe(false);
    },
  );
});

describe("tlsKeyPermissionWarning", () => {
  it("warns for group/other access, names the file, and is silent for 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "key-"));
    try {
      const file = join(dir, "k.pem");
      writeFileSync(file, "x");
      chmodSync(file, 0o600);
      expect(tlsKeyPermissionWarning(file)).toBeNull();
      chmodSync(file, 0o640);
      expect(tlsKeyPermissionWarning(file)).toContain(file);
      chmodSync(file, 0o604);
      expect(tlsKeyPermissionWarning(file)).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("is null for a file that does not exist (the PEM read reports it)", () => {
    expect(tlsKeyPermissionWarning("/nonexistent/key.pem")).toBeNull();
  });
});
