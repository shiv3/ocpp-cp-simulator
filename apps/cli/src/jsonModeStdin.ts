/** Stdin side of JSON Lines mode: one command per line, one response line each. */
import * as readline from "readline";

import { writeLine } from "./jsonLines";
import { toJsonResponse } from "./output";
import type { JsonCommand } from "./types";

/**
 * Reads commands from stdin until EOF. Each line is answered independently
 * (a slow command does not block the next one). On EOF the process exits 0
 * once every command already read has written its response line.
 */
export function readJsonCommands(
  handle: (cmd: JsonCommand) => Promise<unknown>,
  cleanup: () => void,
): void {
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  const inFlight = new Set<Promise<void>>();

  rl.on("line", (line: string) => {
    const task = answerJsonLine(handle, line);
    inFlight.add(task);
    void task.finally(() => inFlight.delete(task));
  });

  rl.on("close", () => {
    void Promise.allSettled([...inFlight]).then(() => {
      cleanup();
      process.exit(0);
    });
  });
}

/** Parses one line and writes its response line. Never rejects. */
async function answerJsonLine(
  handle: (cmd: JsonCommand) => Promise<unknown>,
  line: string,
): Promise<void> {
  const trimmed = line.trim();
  if (!trimmed) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeLine(toJsonResponse(null, false, "Invalid JSON"));
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    writeLine(toJsonResponse(null, false, "Invalid JSON command"));
    return;
  }
  const cmd = parsed as JsonCommand;
  const id = cmd.id ?? null;

  try {
    writeLine(toJsonResponse(id, true, await handle(cmd)));
  } catch (err) {
    writeLine(
      toJsonResponse(
        id,
        false,
        err instanceof Error ? err.message : String(err),
      ),
    );
  }
}
