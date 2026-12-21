import { spawn } from "node:child_process";
import type { HookCall } from "./hookCall";

/** What a hook is told about the run; values reach it as environment only. */
export interface HookContext {
  readonly cpId: string;
  readonly connectorId: number;
  readonly evseId: number;
  readonly idToken: string;
  readonly transactionId: string;
  /** The template the run executes. */
  readonly templateId?: string;
  /** The call the hook should cause (or why there is none). */
  readonly call?: HookCall;
  /** Milliseconds already spent before the start (waiting for a transaction
   *  id); taken off `timeoutMs`, so both count within one limit. */
  readonly waitedMs?: number;
}

/** How a hook ended; `exitCode` is null when it was killed. */
export interface HookResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** The end of what the hook wrote to stderr (bounded). */
  readonly stderrTail: string;
}

export interface HookRunner {
  run(
    name: string,
    context: HookContext,
    signal: AbortSignal,
  ): Promise<HookResult>;
  /** Kills every hook still running, with its process group. */
  killAll(): void;
}

export interface ShellHookRunnerOptions {
  /** Hook name to shell command. */
  readonly commands: Readonly<Record<string, string>>;
  /** A hook that runs longer is killed with its process group. */
  readonly timeoutMs: number;
  /**
   * The environment hooks inherit, with the OCPP_* variables added. Default:
   * the environment of this process, all of it.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Used for OCPP_ID_TOKEN when the run has no transaction yet. */
  readonly fallbackIdToken?: string;
  /** OCPP_EVSE_ID when given, instead of the run's. */
  readonly evseId?: number;
  /** Longest stderr tail kept, characters. Default 2000. */
  readonly stderrTailChars?: number;
  /**
   * Removes secrets from the stderr tail. It runs on a longer stretch than the
   * tail, and the tail is cut afterwards, so a secret that straddles the cut
   * is removed whole and not left as the rest of itself.
   */
  readonly redact?: (text: string) => string;
}

/** Extra characters of stderr kept, beyond the tail, so redaction sees whole secrets. */
const TAIL_MARGIN_CHARS = 8192;

const OWN_VARIABLES =
  /^OCPP_(CP_ID|CONNECTOR_ID|EVSE_ID|ID_TOKEN|TRANSACTION_ID|TEMPLATE_ID|CALL_ACTION|CALL_PAYLOAD|CALL_ERROR)$/;

/**
 * The hook that runs when the profile has no command of its own for a name
 * (#1166): one command that posts `$OCPP_CALL_ACTION` and `$OCPP_CALL_PAYLOAD`
 * can serve every template.
 */
export const DEFAULT_HOOK = "default";

/** A value for the environment: no NUL, which the OS cannot carry. */
const envValue = (v: string | number): string =>
  String(v).replace(/\0/g, "").slice(0, 4096);

/**
 * Runs hooks as `sh -c <command>` (#1166): own process group, no stdin,
 * stdout discarded, only the tail of stderr kept. The command comes from the
 * profile and is never built from run data: what the CSMS chose (a transaction
 * id) reaches the shell only as an environment variable, which the command
 * quotes itself (`"$OCPP_TRANSACTION_ID"`).
 *
 * The whole group is killed on timeout, when the signal aborts, on `killAll`,
 * and when the shell has exited (a child left in the background does not
 * outlive the hook). A child that calls setsid escapes; nothing here can
 * follow it.
 */
export function createShellHookRunner(
  options: ShellHookRunnerOptions,
): HookRunner {
  const live = new Set<number>();
  const tailChars = options.stderrTailChars ?? 2000;

  const killGroup = (pid: number): void => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  };

  return {
    run(name, context, signal) {
      const command = Object.hasOwn(options.commands, name)
        ? options.commands[name]
        : Object.hasOwn(options.commands, DEFAULT_HOOK)
          ? options.commands[DEFAULT_HOOK]
          : undefined;
      if (command === undefined) {
        return Promise.reject(new Error(`hook ${name} is not in the profile`));
      }
      return new Promise<HookResult>((resolve, reject) => {
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(options.env ?? process.env)) {
          if (v !== undefined && !OWN_VARIABLES.test(k)) env[k] = v;
        }
        env.OCPP_CP_ID = envValue(context.cpId);
        env.OCPP_CONNECTOR_ID = envValue(context.connectorId);
        env.OCPP_EVSE_ID = envValue(options.evseId ?? context.evseId);
        env.OCPP_ID_TOKEN = envValue(
          context.idToken || options.fallbackIdToken || "",
        );
        env.OCPP_TRANSACTION_ID = envValue(context.transactionId);
        env.OCPP_TEMPLATE_ID = envValue(context.templateId ?? "");
        env.OCPP_CALL_ACTION = envValue(context.call?.action ?? "");
        // Never cut: a payload above the limit was refused when it was
        // resolved, and the hook then has the reason instead of a payload.
        env.OCPP_CALL_PAYLOAD = (context.call?.payload ?? "").replace(
          /\0/g,
          "",
        );
        env.OCPP_CALL_ERROR = envValue(context.call?.error ?? "");

        let child: ReturnType<typeof spawn>;
        try {
          child = spawn("sh", ["-c", command], {
            detached: true,
            stdio: ["ignore", "ignore", "pipe"],
            env,
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const pid = child.pid;
        if (pid === undefined) {
          child.once("error", (err) => reject(err));
          return;
        }
        live.add(pid);
        let tail = "";
        let timedOut = false;
        let aborted = false;
        let settled = false;
        // Once the shell has exited its process group id may be given to
        // another process: it is signalled for the last time at that moment.
        let exited = false;
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk: string) => {
          tail = (tail + chunk).slice(-(tailChars + TAIL_MARGIN_CHARS));
        });
        const timer = setTimeout(
          () => {
            if (exited) return;
            timedOut = true;
            killGroup(pid);
          },
          Math.max(1, options.timeoutMs - (context.waitedMs ?? 0)),
        );
        const onAbort = (): void => {
          if (exited) return;
          aborted = true;
          killGroup(pid);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
        const cleanup = (): void => {
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          if (!exited) killGroup(pid);
          live.delete(pid);
        };
        child.once("error", (err) => {
          if (settled) return;
          cleanup();
          reject(err);
        });
        // `exit` is the shell's end. `close` would wait for stderr to end,
        // which a child left in the background holds open.
        child.once("exit", (code) => {
          if (!exited) {
            exited = true;
            killGroup(pid);
            live.delete(pid);
          }
          // Give the pipe a moment to hand over the last bytes.
          setTimeout(() => {
            if (settled) return;
            cleanup();
            resolve({
              exitCode: timedOut || aborted ? null : code,
              timedOut,
              stderrTail: (options.redact ? options.redact(tail) : tail).slice(
                -tailChars,
              ),
            });
          }, 20);
        });
      });
    },
    killAll() {
      for (const pid of live) killGroup(pid);
    },
  };
}
