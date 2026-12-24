import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLifecycle } from "../lifecycle";
import type { CPRegistry } from "../CPRegistry";

// removeStalePid is private to lifecycle.ts; it runs when createLifecycle is
// given a pidPath. Doc: the daemon refuses to start while the pid file names a
// live process ("Another server is already running"), and overwrites a stale
// one (lifecycle.ts removeStalePid, "process not running, safe to overwrite").

const registry = { shutdownAll: vi.fn() } as unknown as CPRegistry;

let dir: string;
let pidPath: string;
let stderr: string[];
let exit: ReturnType<typeof vi.spyOn>;

/** A pid that belonged to a process that has exited and been reaped. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["--version"]);
  if (child.pid === undefined) throw new Error("no pid");
  return child.pid;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ocpp-pid-"));
  pidPath = path.join(dir, "server.pid");
  stderr = [];
  vi.spyOn(process.stderr, "write").mockImplementation(((s: string) => {
    stderr.push(String(s));
    return true;
  }) as never);
  // A recording stub, not a throwing one: removeStalePid calls exit inside its
  // own try block, so a throw would be swallowed by its "not running" catch.
  exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("createLifecycle pid file (removeStalePid)", () => {
  it("refuses with the message and exit 1 when the pid file names a live process", () => {
    // Another live process; the own pid counts as a leftover of an earlier run.
    fs.writeFileSync(pidPath, String(process.ppid));

    createLifecycle({ pidPath, registry });

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr.join("")).toContain(
      `Error: Another server is already running (PID ${process.ppid})`,
    );
  });

  it("overwrites the pid file of a process that is no longer running", () => {
    const dead = deadPid();
    fs.writeFileSync(pidPath, String(dead));

    createLifecycle({ pidPath, registry });

    expect(fs.readFileSync(pidPath, "utf-8")).toBe(String(process.pid));
    expect(stderr.join("")).not.toContain("Another server");
    expect(exit).not.toHaveBeenCalled();
  });

  it("overwrites a pid file that holds no number", () => {
    fs.writeFileSync(pidPath, "not-a-pid\n");

    createLifecycle({ pidPath, registry });

    expect(fs.readFileSync(pidPath, "utf-8")).toBe(String(process.pid));
  });

  it("creates the pid file when there is none", () => {
    createLifecycle({ pidPath, registry });

    expect(fs.readFileSync(pidPath, "utf-8")).toBe(String(process.pid));
  });
});
