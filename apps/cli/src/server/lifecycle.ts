import * as fs from "fs";
import type { CPRegistry } from "./CPRegistry";
import type { RuntimeServer } from "../runtime";

type AnyServer = RuntimeServer;

export interface Lifecycle {
  attachServer(server: AnyServer): void;
  /** Tears everything down and exits; `exitCode` defaults to 0. */
  requestShutdown(exitCode?: number): void;
  installSignalHandlers(): void;
}

export interface LifecycleOptions {
  readonly pidPath: string | null;
  readonly registry: CPRegistry;
  readonly onShutdownStart?: () => void;
  /**
   * #622: runs first on a signal-driven or requested shutdown and is awaited
   * before anything is torn down (stop the transactions, wait for the CSMS).
   * A second shutdown request while it runs skips what is left of the wait.
   * Errors are logged and do not stop the shutdown.
   */
  readonly beforeShutdown?: (skip: Promise<void>) => Promise<void>;
}

export function createLifecycle(opts: LifecycleOptions): Lifecycle {
  const servers: AnyServer[] = [];
  let shuttingDown = false;

  if (opts.pidPath) {
    removeStalePid(opts.pidPath);
    writePidFile(opts.pidPath);
  }

  let skipWait: (() => void) | null = null;
  const skipped = new Promise<void>((resolve) => {
    skipWait = resolve;
  });

  const requestShutdown = (exitCode = 0): void => {
    if (shuttingDown) {
      // A second SIGINT / SIGTERM while the graceful wait runs: stop waiting.
      skipWait?.();
      return;
    }
    shuttingDown = true;

    process.stderr.write("[server] Shutting down...\n");
    if (opts.beforeShutdown) {
      opts
        .beforeShutdown(skipped)
        .catch((err: unknown) => {
          process.stderr.write(
            `[server] Graceful shutdown step failed: ${err instanceof Error ? err.message : String(err)}\n`,
          );
        })
        .then(() => teardown(exitCode));
      return;
    }
    teardown(exitCode);
  };

  const teardown = (exitCode: number): void => {
    opts.onShutdownStart?.();

    for (const server of servers) {
      try {
        server.stop(true);
      } catch {
        // ignore
      }
    }

    opts.registry.shutdownAll();

    if (opts.pidPath) {
      try {
        fs.unlinkSync(opts.pidPath);
      } catch {
        // ignore
      }
    }

    process.exit(exitCode);
  };

  return {
    attachServer(server) {
      servers.push(server);
    },
    requestShutdown,
    installSignalHandlers() {
      // Wrapped: the listener receives the signal name, not an exit code.
      process.on("SIGINT", () => requestShutdown());
      process.on("SIGTERM", () => requestShutdown());
    },
  };
}

function removeStalePid(pidPath: string): void {
  let pidStr: string;
  try {
    pidStr = fs.readFileSync(pidPath, "utf-8").trim();
  } catch {
    return; // no pid file, fine
  }
  const pid = parseInt(pidStr, 10);
  // Our own PID is a leftover of an earlier run (a restarted container
  // gets the same PID again), not another server.
  if (isNaN(pid) || pid <= 0 || pid === process.pid) return;
  if (!isAlive(pid)) return;
  process.stderr.write(
    `Error: Another server is already running (PID ${pid})\n`,
  );
  process.exit(1);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Writes a fresh file next to the PID path and renames it into place, so a
 * symlink planted at the path (shared /tmp) is replaced, never written through.
 */
function writePidFile(pidPath: string): void {
  const tmp = `${pidPath}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, String(process.pid), { encoding: "utf-8", flag: "wx" });
  fs.renameSync(tmp, pidPath);
}
