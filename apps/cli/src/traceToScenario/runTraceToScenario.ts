/**
 * `ocpp-cp-sim trace to-scenario` (#1618): a recorded session as a scenario
 * file. The scenario goes to --output or stdout; the report of what it cannot
 * express goes to stderr. Exit 0 = written, 2 = bad input or nothing to convert.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { readTraceText } from "@ocpp-cp-simulator/trace/invariants/readTraceText";
import {
  convertTraceToScenario,
  type ConversionReport,
} from "@ocpp-cp-simulator/trace/toScenario/index";
import type { TraceToScenarioArgs } from "./parseTraceToScenarioArgs";

export interface TraceToScenarioIo {
  readonly readFile: (path: string) => string;
  readonly readStdin: () => string;
  readonly writeFile: (path: string, text: string) => void;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

const defaultIo: TraceToScenarioIo = {
  readFile: (path) => readFileSync(path, "utf8"),
  readStdin: () => readFileSync(0, "utf8"),
  writeFile: (path, text) => writeFileSync(path, text),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export function formatReport(r: ConversionReport): string {
  const flags = [
    r.identity.vendor !== undefined &&
      `--vendor ${JSON.stringify(r.identity.vendor)}`,
    r.identity.model !== undefined &&
      `--model ${JSON.stringify(r.identity.model)}`,
  ].filter(Boolean);
  return (
    `Converted ${r.chargePointId} (OCPP ${r.ocppVersion}), connector ${r.connectorId}: ${r.steps} steps.\n` +
    (flags.length > 0
      ? `Run the station with ${flags.join(" ")} to match the recorded identity.\n`
      : "") +
    "Not expressed in the scenario:\n" +
    r.notExpressed.map((n) => `  - ${n}\n`).join("")
  );
}

export function runTraceToScenario(
  args: TraceToScenarioArgs,
  io: TraceToScenarioIo = defaultIo,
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
  const parsed = readTraceText(text, { lenient: true });
  if (!parsed.ok) {
    io.stderr(`Error: ${args.file}: ${parsed.message}\n`);
    return 2;
  }
  const result = convertTraceToScenario(parsed.records, {
    skippedRecords: parsed.skipped,
    ...(args.cpId !== undefined ? { cpId: args.cpId } : {}),
    ...(args.connectorId !== undefined
      ? { connectorId: args.connectorId }
      : {}),
    ...(args.maxGapSeconds !== undefined
      ? { maxGapSeconds: args.maxGapSeconds }
      : {}),
  });
  if (!result.ok) {
    io.stderr(`Error: ${result.message}\n`);
    return 2;
  }
  const json = `${JSON.stringify(result.scenario, null, 2)}\n`;
  if (args.output !== undefined) {
    try {
      io.writeFile(args.output, json);
    } catch (err) {
      io.stderr(
        `Error: cannot write ${args.output}: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 2;
    }
  } else io.stdout(json);
  io.stderr(
    args.json
      ? `${JSON.stringify(result.report)}\n`
      : formatReport(result.report),
  );
  return 0;
}
