import { readFileSync } from "node:fs";
import {
  stationValuesSchema,
  type Params,
} from "@ocpp-cp-simulator/contracts/index";

/** Split one CSV record; double quotes group, "" is a quote. */
function csvRecords(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v !== "")) rows.push(row);
  return rows;
}

/**
 * Read `--station-values <file>` on the client: CSV (header row = keys) or a
 * JSON array of objects of strings. The rows go to the daemon inline; the
 * daemon never opens a path from params.
 */
export function readStationValuesFile(
  file: string,
): NonNullable<Params<"cp.create_many">["stationValues"]> {
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  let rows: unknown;
  if (file.toLowerCase().endsWith(".json")) {
    rows = JSON.parse(text);
  } else {
    const [header, ...body] = csvRecords(text);
    if (!header) throw new Error(`${file}: empty CSV`);
    rows = body.map((r) => {
      if (r.length !== header.length) {
        throw new Error(
          `${file}: a row has ${r.length} column(s), the header has ${header.length}`,
        );
      }
      return Object.fromEntries(header.map((k, i) => [k.trim(), r[i]]));
    });
  }
  const parsed = stationValuesSchema.safeParse(rows);
  if (!parsed.success) {
    // The path and rule only: an issue message can quote a value.
    throw new Error(
      `${file}: expected rows of string values with keys of [A-Za-z0-9_.-] (at most 64 characters, values at most 1024)`,
    );
  }
  return parsed.data;
}

/** Put the file's rows into a `--send` command for `cp.create_many`. */
export function withStationValues(sendJson: string, file: string): string {
  let cmd: { command?: unknown; params?: Record<string, unknown> };
  try {
    cmd = JSON.parse(sendJson);
  } catch {
    return sendJson; // sendCommand reports the bad JSON
  }
  if (cmd.command !== "cp.create_many") {
    throw new Error("--station-values applies to --send of cp.create_many");
  }
  return JSON.stringify({
    ...cmd,
    params: { ...cmd.params, stationValues: readStationValuesFile(file) },
  });
}
