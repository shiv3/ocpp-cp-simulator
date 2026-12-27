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
    for (const path of Object.keys(set)) {
      if (parsePath(path) === null) return `set: "${path}" is not a path`;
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
