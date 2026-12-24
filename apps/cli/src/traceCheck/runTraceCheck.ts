/**
 * `ocpp-cp-sim trace check` (#1227): reads a trace file, runs the invariant
 * checker and prints the result. Exit 0 when nothing is violated, 1 on any
 * violation, 2 when the file cannot be read or is not a trace.
 */
import { readFileSync } from "node:fs";
import { checkTraceInvariants } from "@ocpp-cp-simulator/trace/invariants/checkTraceInvariants";
import { formatResult } from "@ocpp-cp-simulator/trace/invariants/formatResult";
import { readTraceText } from "@ocpp-cp-simulator/trace/invariants/readTraceText";
import type { TraceCheckArgs } from "./parseTraceCheckArgs";

export interface TraceCheckIo {
  readonly readFile: (path: string) => string;
  readonly readStdin: () => string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

const defaultIo: TraceCheckIo = {
  readFile: (path) => readFileSync(path, "utf8"),
  readStdin: () => readFileSync(0, "utf8"),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export function runTraceCheck(
  args: TraceCheckArgs,
  io: TraceCheckIo = defaultIo,
): number {
  let text: string;
  try {
    text = args.file === "-" ? io.readStdin() : io.readFile(args.file);
  } catch (err) {
    io.stderr(
      `Error: cannot read ${args.file}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }
  const parsed = readTraceText(text);
  if (!parsed.ok) {
    io.stderr(`Error: ${args.file}: ${parsed.message}\n`);
    return 2;
  }
  const result = checkTraceInvariants(parsed.records, args.options);
  io.stdout(
    args.json
      ? `${JSON.stringify(result)}\n`
      : formatResult(result, args.maxShown),
  );
  return result.ok ? 0 : 1;
}
