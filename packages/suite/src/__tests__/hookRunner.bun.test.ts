import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createShellHookRunner,
  type HookContext,
  type HookRunner,
} from "../hookRunner";

const dirs: string[] = [];
const runners: HookRunner[] = [];
afterEach(() => {
  for (const r of runners.splice(0)) r.killAll();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "hook-"));
  dirs.push(d);
  return d;
}

const ctx: HookContext = {
  cpId: "CP1",
  connectorId: 1,
  evseId: 1,
  idToken: "",
  transactionId: "",
};
const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function runner(
  commands: Record<string, string>,
  extra: Partial<Parameters<typeof createShellHookRunner>[0]> = {},
): HookRunner {
  const r = createShellHookRunner({ commands, timeoutMs: 5000, ...extra });
  runners.push(r);
  return r;
}
const never = new AbortController().signal;

describe("shell hook runner (#1166)", () => {
  it("passes the five variables through the environment, empty when there is none", async () => {
    const out = join(tmp(), "env");
    const r = runner({
      h: `printf '%s|%s|%s|%s|%s' "$OCPP_CP_ID" "$OCPP_CONNECTOR_ID" "$OCPP_EVSE_ID" "$OCPP_ID_TOKEN" "$OCPP_TRANSACTION_ID" > ${out}`,
    });
    const result = await r.run("h", ctx, never);
    expect(result.exitCode).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("CP1|1|1||");
    await r.run("h", { ...ctx, idToken: "T1", transactionId: "42" }, never);
    expect(readFileSync(out, "utf8")).toBe("CP1|1|1|T1|42");
  });

  it("a hostile transaction id is data: it is not executed", async () => {
    const dir = tmp();
    const marker = join(dir, "pwned");
    const out = join(dir, "out");
    const r = runner({ h: `printf '%s' "$OCPP_TRANSACTION_ID" > ${out}` });
    const hostile = `x"; touch ${marker}; echo "$(touch ${marker}) \`touch ${marker}\` \u0000end`;
    const result = await r.run("h", { ...ctx, transactionId: hostile }, never);
    expect(result.exitCode).toBe(0);
    expect(existsSync(marker)).toBe(false);
    // The NUL byte, which no environment can carry, is dropped.
    expect(readFileSync(out, "utf8")).toBe(hostile.replace("\u0000", ""));
  });

  it("a failing hook gives its exit code and the tail of stderr only", async () => {
    const r = runner(
      {
        h: "i=0; while [ $i -lt 2000 ]; do echo line-$i >&2; i=$((i+1)); done; exit 7",
      },
      { stderrTailChars: 100 },
    );
    const result = await r.run("h", ctx, never);
    expect(result.exitCode).toBe(7);
    expect(result.timedOut).toBe(false);
    expect(result.stderrTail.length).toBeLessThanOrEqual(100);
    expect(result.stderrTail).toContain("line-1999");
    expect(result.stderrTail).not.toContain("line-0\n");
  });

  it("the timeout kills the shell and its grandchildren", async () => {
    const pids = join(tmp(), "pids");
    const r = runner(
      {
        h: `sleep 60 & echo $! >> ${pids}; sleep 60 & echo $! >> ${pids}; wait`,
      },
      { timeoutMs: 400 },
    );
    const started = Date.now();
    const result = await r.run("h", ctx, never);
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(3000);
    const list = readFileSync(pids, "utf8").trim().split("\n").map(Number);
    expect(list.length).toBe(2);
    await sleep(100);
    for (const pid of list) expect(alive(pid)).toBe(false);
  });

  it("a background child does not outlive the shell that started it", async () => {
    const pidFile = join(tmp(), "pid");
    const r = runner({ h: `sleep 60 & echo $! > ${pidFile}; exit 0` });
    const result = await r.run("h", ctx, never);
    expect(result.exitCode).toBe(0);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await sleep(100);
    expect(alive(pid)).toBe(false);
  });

  it("aborting the signal kills the whole group", async () => {
    const pidFile = join(tmp(), "pid");
    const r = runner({ h: `sleep 60 & echo $! > ${pidFile}; wait` });
    const abort = new AbortController();
    const done = r.run("h", ctx, abort.signal);
    for (let i = 0; i < 50 && !existsSync(pidFile); i++) await sleep(50);
    abort.abort();
    const result = await done;
    expect(result.exitCode).toBeNull();
    const pid = Number(readFileSync(pidFile, "utf8"));
    await sleep(100);
    expect(alive(pid)).toBe(false);
  });

  it("killAll ends every hook still running", async () => {
    const pidFile = join(tmp(), "pid");
    const r = runner({ h: `sleep 60 & echo $! > ${pidFile}; wait` });
    const done = r.run("h", ctx, never);
    for (let i = 0; i < 50 && !existsSync(pidFile); i++) await sleep(50);
    r.killAll();
    await done;
    await sleep(100);
    expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
  });

  it("has no stdin, and discards stdout", async () => {
    const out = join(tmp(), "out");
    const r = runner({
      h: `if read line; then echo got > ${out}; else echo eof > ${out}; fi; echo noise`,
    });
    await r.run("h", ctx, never);
    expect(readFileSync(out, "utf8").trim()).toBe("eof");
  });

  it("inherits the caller's environment, replacing the five variables", async () => {
    const out = join(tmp(), "out");
    const r = runner(
      { h: `printf '%s|%s' "$CALLER_VAR" "$OCPP_CP_ID" > ${out}` },
      {
        env: {
          CALLER_VAR: "inherited",
          OCPP_CP_ID: "stale",
          PATH: process.env.PATH,
        },
      },
    );
    await r.run("h", ctx, never);
    expect(readFileSync(out, "utf8")).toBe("inherited|CP1");
  });

  it("uses the profile's token and evse when the run has none", async () => {
    const out = join(tmp(), "out");
    const r = runner(
      { h: `printf '%s|%s' "$OCPP_ID_TOKEN" "$OCPP_EVSE_ID" > ${out}` },
      { fallbackIdToken: "PROFILE-TOKEN", evseId: 3 },
    );
    await r.run("h", ctx, never);
    expect(readFileSync(out, "utf8")).toBe("PROFILE-TOKEN|3");
    await r.run("h", { ...ctx, idToken: "RUNNING" }, never);
    expect(readFileSync(out, "utf8")).toBe("RUNNING|3");
  });

  it("rejects a name the profile does not have", async () => {
    const r = runner({});
    await expect(r.run("nope", ctx, never)).rejects.toThrow(
      /not in the profile/,
    );
  });
});

void writeFileSync;
