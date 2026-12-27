// Pure payload edits for wire rules (`chargerCapabilities.faults`, actions
// `rewrite`): a path is dotted keys with `[i]` for array items, for example
// `idTagInfo.status` or `meterValue[0].sampledValue[1].value`.

const SEGMENT = /^([A-Za-z_$][A-Za-z0-9_$-]*)((?:\[\d+\])*)$/;
const MAX_PATH_DEPTH = 16;
/** Largest array index a path may name: a bigger one would have the frame
 *  grow into a huge array when it is written. */
const MAX_INDEX = 1000;
/** Keys that would reach the prototype chain of every object. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export type PathStep = string | number;

/** The steps of a path, or `null` when it is malformed. */
export function parsePath(path: string): PathStep[] | null {
  if (path === "") return null;
  const steps: PathStep[] = [];
  for (const part of path.split(".")) {
    const m = SEGMENT.exec(part);
    if (m === null || FORBIDDEN_KEYS.has(m[1]!)) return null;
    steps.push(m[1]!);
    for (const idx of m[2]!.matchAll(/\[(\d+)\]/g)) {
      const n = Number(idx[1]);
      if (n > MAX_INDEX) return null;
      steps.push(n);
    }
  }
  return steps.length > MAX_PATH_DEPTH ? null : steps;
}

/** Why a `set` / `remove` pair cannot be applied, or `null`. */
export function frameEditProblem(set: unknown, remove: unknown): string | null {
  if (set === undefined && remove === undefined) {
    return "rewrite needs set, remove or both";
  }
  if (set !== undefined) {
    if (typeof set !== "object" || set === null || Array.isArray(set)) {
      return "set must be an object of path: value";
    }
    for (const [path, value] of Object.entries(set)) {
      if (parsePath(path) === null) return `set: "${path}" is not a path`;
      const problem = stationRefProblem(value);
      if (problem !== null) return `set "${path}": ${problem}`;
    }
  }
  if (remove !== undefined) {
    if (!Array.isArray(remove) || remove.some((p) => typeof p !== "string")) {
      return "remove must be a list of paths";
    }
    for (const path of remove) {
      if (parsePath(path as string) === null) {
        return `remove: "${String(path)}" is not a path`;
      }
    }
  }
  return null;
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** `payload` with the edits applied (a copy); a step through a missing or
 *  scalar value is created for `set` and skipped for `remove`. */
export function applyFrameEdit(
  payload: unknown,
  set: Readonly<Record<string, unknown>> | undefined,
  remove: readonly string[] | undefined,
): unknown {
  let root: unknown = clone(payload);
  for (const [path, value] of Object.entries(set ?? {})) {
    const steps = parsePath(path);
    if (steps === null) continue;
    if (typeof root !== "object" || root === null) root = {};
    let node = root as Record<PathStep, unknown>;
    steps.forEach((step, i) => {
      if (i === steps.length - 1) {
        node[step] = clone(value);
        return;
      }
      const next = Object.hasOwn(node, step) ? node[step] : undefined;
      if (typeof next !== "object" || next === null) {
        node[step] = typeof steps[i + 1] === "number" ? [] : {};
      }
      node = node[step] as Record<PathStep, unknown>;
    });
  }
  for (const path of remove ?? []) {
    const steps = parsePath(path);
    if (steps === null) continue;
    let node: unknown = root;
    for (const step of steps.slice(0, -1)) {
      if (typeof node !== "object" || node === null) {
        node = undefined;
        break;
      }
      node = Object.hasOwn(node, step)
        ? (node as Record<PathStep, unknown>)[step]
        : undefined;
    }
    if (typeof node !== "object" || node === null) continue;
    const last = steps[steps.length - 1]!;
    if (Array.isArray(node) && typeof last === "number") node.splice(last, 1);
    else delete (node as Record<PathStep, unknown>)[last];
  }
  return root;
}

// Values read from the station when a rule fires: a `set` value may be
// `{ "$from": "station.connector.1.transactionId" }`, or `{ "$from":
// "station.now", "offsetSeconds": -30, "format": "noFraction", "utcOffset":
// "+09:00" }`. Whole values only; an object with other keys is an ordinary
// object, except that `station.now` takes its own options.

const STATION_PATH =
  /^station\.(now|connector\.[1-9][0-9]{0,2}\.(transactionId|idTag|meterWh|status))$/;
const UTC_OFFSET = /^[+-](0[0-9]|1[0-4]):[0-5][0-9]$/;
const NOW_KEYS = new Set(["$from", "offsetSeconds", "format", "utcOffset"]);
const MAX_OFFSET_SECONDS = 7 * 86_400;

function isRef(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).$from === "string"
  );
}

/** Why a `set` value cannot be read from the station, or `null`. */
export function stationRefProblem(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const problem = stationRefProblem(item);
      if (problem !== null) return problem;
    }
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  if (!isRef(value)) {
    for (const item of Object.values(value)) {
      const problem = stationRefProblem(item);
      if (problem !== null) return problem;
    }
    return null;
  }
  const path = value.$from as string;
  const m = STATION_PATH.exec(path);
  if (m === null) {
    return `$from "${path}" is not a station value (station.now, station.connector.<n>.transactionId|idTag|meterWh|status)`;
  }
  if (m[1] !== "now") {
    return Object.keys(value).length === 1
      ? null
      : `$from "${path}" takes no other keys`;
  }
  const stray = Object.keys(value).find((k) => !NOW_KEYS.has(k));
  if (stray !== undefined) return `station.now: ${stray} is not an option`;
  const { offsetSeconds, format, utcOffset } = value;
  if (
    offsetSeconds !== undefined &&
    (typeof offsetSeconds !== "number" ||
      !Number.isFinite(offsetSeconds) ||
      Math.abs(offsetSeconds) > MAX_OFFSET_SECONDS)
  ) {
    return "station.now: offsetSeconds must be a number within a week";
  }
  if (format !== undefined && format !== "iso" && format !== "noFraction") {
    return 'station.now: format is "iso" or "noFraction"';
  }
  if (
    utcOffset !== undefined &&
    (typeof utcOffset !== "string" || !UTC_OFFSET.test(utcOffset))
  ) {
    return 'station.now: utcOffset is like "+09:00"';
  }
  return null;
}

/** The time as text: UTC with `Z`, or local with `utcOffset`. */
export function formatStationTime(
  nowMs: number,
  options: { offsetSeconds?: number; format?: string; utcOffset?: string },
): string {
  const at = nowMs + (options.offsetSeconds ?? 0) * 1000;
  const zone = options.utcOffset;
  let shown = at;
  if (zone !== undefined) {
    const sign = zone.startsWith("-") ? -1 : 1;
    shown +=
      sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4))) * 60_000;
  }
  const iso = new Date(shown).toISOString().replace("Z", "");
  const text =
    options.format === "noFraction" ? iso.replace(/\.\d+$/, "") : iso;
  return `${text}${zone ?? "Z"}`;
}

/** `value` with every station reference replaced by what `read` returns for
 *  its path (`null` when the station has nothing there). */
export function resolveStationRefs(
  value: unknown,
  read: (path: string, ref: Record<string, unknown>) => unknown,
): unknown {
  if (Array.isArray(value))
    return value.map((v) => resolveStationRefs(v, read));
  if (typeof value !== "object" || value === null) return value;
  if (isRef(value)) return read(value.$from as string, value) ?? null;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, resolveStationRefs(v, read)]),
  );
}
