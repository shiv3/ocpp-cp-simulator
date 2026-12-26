// Shared by the trace replay and trace to-scenario end-to-end tests (#1618):
// the real CLI as a station in JSON mode, fed commands, recording its trace;
// and the CLI as a subprocess for the trace subcommands.
import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(
  new URL("../../../../..", import.meta.url),
);
export const main = join(repoRoot, "apps/cli/src/main.ts");

export type Command = readonly [string, Record<string, unknown>?];

export interface DriveOptions {
  readonly csmsUrl: string;
  readonly ocppVersion: "OCPP-1.6J" | "OCPP-2.0.1";
  readonly commands: readonly Command[];
  readonly traceFile?: string;
  readonly extraArgs?: readonly string[];
  /** Polled after the last command; stdin is closed when it holds (or after 20 s). */
  readonly until?: () => boolean;
}

/** Runs the simulator as a station on connector 1; returns its response lines. */
export async function driveStation(options: DriveOptions): Promise<string[]> {
  const proc = Bun.spawn(
    [
      process.execPath,
      main,
      "--json",
      "--ws-url",
      options.csmsUrl,
      "--cp-id",
      "REPLAYCP",
      "--connectors",
      "1",
      "--ocpp-version",
      options.ocppVersion,
      ...(options.traceFile ? ["--trace-output", options.traceFile] : []),
      ...(options.extraArgs ?? []),
    ],
    { cwd: repoRoot, stdin: "pipe", stdout: "pipe", stderr: "ignore" },
  );
  const lines: string[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    const reader = proc.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        lines.push(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
  })();
  const answered = async (id: string): Promise<string> => {
    for (let waited = 0; waited < 30_000; waited += 20) {
      const hit = lines.find((l) => l.startsWith(`{"id":"${id}"`));
      if (hit !== undefined) return hit;
      await Bun.sleep(20);
    }
    throw new Error(`no answer to ${id}; saw:\n${lines.join("\n")}`);
  };
  const responses: string[] = [];
  let i = 0;
  for (const [command, params] of options.commands) {
    const id = `t${i++}`;
    proc.stdin.write(
      `${JSON.stringify({ id, command, ...(params ? { params } : {}) })}\n`,
    );
    await proc.stdin.flush();
    const response = await answered(id);
    expect(response).toContain('"ok":true');
    responses.push(response);
    await Bun.sleep(150); // the CSMS's answer and the follow-up frames
  }
  for (
    let waited = 0;
    options.until && !options.until() && waited < 20_000;
    waited += 50
  )
    await Bun.sleep(50);
  await Bun.sleep(200);
  await proc.stdin.end();
  expect(await proc.exited).toBe(0);
  return responses;
}

export interface CliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** `ocpp-cp-sim <args>` as a subprocess. */
export async function runCli(args: readonly string[]): Promise<CliRun> {
  const proc = Bun.spawn([process.execPath, main, ...args], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

export const records = (file: string): Array<Record<string, unknown>> =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

/** The actions of the CALLs of one direction, in order. */
export const calls = (file: string, direction = "cp-to-csms"): string[] =>
  records(file)
    .filter((r) => r.messageType === "CALL" && r.direction === direction)
    .map((r) => String(r.action));
