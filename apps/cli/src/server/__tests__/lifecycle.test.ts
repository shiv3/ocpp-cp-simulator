import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLifecycle } from "../lifecycle";
import type { CPRegistry } from "../CPRegistry";

function fakeRegistry() {
  return { shutdownAll: vi.fn() } as unknown as CPRegistry & {
    shutdownAll: ReturnType<typeof vi.fn>;
  };
}

describe("createLifecycle.requestShutdown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("closes the tunnel first, then the listeners and the registry, and exits with the requested code (#183)", () => {
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const order: string[] = [];
    const registry = fakeRegistry();
    registry.shutdownAll.mockImplementation(() => order.push("registry"));
    const lifecycle = createLifecycle({
      pidPath: null,
      registry,
      onShutdownStart: () => order.push("tunnel"),
    });
    lifecycle.attachServer({
      stop: () => order.push("server"),
    } as never);

    lifecycle.requestShutdown(1);

    expect(order).toEqual(["tunnel", "server", "registry"]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("exits 0 by default and ignores a second request", () => {
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const registry = fakeRegistry();
    const lifecycle = createLifecycle({ pidPath: null, registry });

    lifecycle.requestShutdown();
    lifecycle.requestShutdown(1);

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(registry.shutdownAll).toHaveBeenCalledTimes(1);
  });
});

describe("createLifecycle PID file", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lifecycle-pid-"));
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function mockExit() {
    return vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
  }

  it("treats a PID file holding its own PID as stale (container restart)", () => {
    const exit = mockExit();
    const pidPath = path.join(dir, "server.pid");
    fs.writeFileSync(pidPath, String(process.pid));

    createLifecycle({ pidPath, registry: fakeRegistry() });

    expect(exit).not.toHaveBeenCalled();
    expect(fs.readFileSync(pidPath, "utf-8")).toBe(String(process.pid));
  });

  it("refuses to start when the recorded PID is alive under another user (EPERM)", () => {
    const exit = mockExit();
    const pidPath = path.join(dir, "server.pid");
    fs.writeFileSync(pidPath, "424242");
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });

    createLifecycle({ pidPath, registry: fakeRegistry() });

    expect(exit).toHaveBeenCalledWith(1);
  });

  it("replaces a symlink at the PID path instead of writing through it", () => {
    mockExit();
    const pidPath = path.join(dir, "server.pid");
    const victim = path.join(dir, "victim.txt");
    fs.writeFileSync(victim, "keep me");
    fs.symlinkSync(victim, pidPath);

    createLifecycle({ pidPath, registry: fakeRegistry() });

    expect(fs.readFileSync(victim, "utf-8")).toBe("keep me");
    expect(fs.lstatSync(pidPath).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(pidPath, "utf-8")).toBe(String(process.pid));
  });
});
