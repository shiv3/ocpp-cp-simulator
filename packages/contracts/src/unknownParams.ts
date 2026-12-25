import type { z } from "zod";

/**
 * Strict params (SPEC-09): every control-plane surface — Socket.IO, MCP, the
 * CLI client and JSON Lines — refuses a key its method's schema does not
 * declare, instead of dropping it. A misspelled optional field (`tagid`,
 * `maxDuration`) used to be accepted and ignored, so a run did something other
 * than what the caller wrote and said nothing.
 *
 * The schemas stay zod's default "strip" objects: the check runs beside the
 * parse, on the raw value, so a handler still receives exactly what the
 * schema parsed. Objects that opt into extra keys (`.passthrough()`,
 * `z.looseObject`, a catch-all) are not checked below that point, and a value
 * the schema does not describe structurally (a transform, `z.unknown()`) is
 * not looked into.
 */

/** A request that sets this key to `true` in its params is parsed the old
 *  way: unknown keys are dropped, not refused. Removed before the parse. */
export const LENIENT_PARAMS_KEY = "$lenient";

interface ZodDefLike {
  readonly type: string;
  readonly shape?: Record<string, z.ZodType>;
  readonly catchall?: z.ZodType;
  readonly innerType?: z.ZodType;
  readonly element?: z.ZodType;
  readonly options?: readonly z.ZodType[];
  readonly in?: z.ZodType;
  readonly left?: z.ZodType;
  readonly right?: z.ZodType;
  readonly valueType?: z.ZodType;
  readonly items?: readonly z.ZodType[];
  readonly getter?: () => z.ZodType;
}

function defOf(schema: z.ZodType): ZodDefLike {
  return (schema as unknown as { _zod: { def: ZodDefLike } })._zod.def;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const WRAPPERS = new Set([
  "optional",
  "nullable",
  "default",
  "prefault",
  "readonly",
  "catch",
  "nonoptional",
  "success",
]);

/** Dotted paths of the keys in `value` that `schema` does not declare. */
export function unknownParamKeys(
  schema: z.ZodType,
  value: unknown,
  path = "",
): string[] {
  const def = defOf(schema);
  if (WRAPPERS.has(def.type) && def.innerType) {
    return unknownParamKeys(def.innerType, value, path);
  }
  switch (def.type) {
    case "object":
      return unknownObjectKeys(def, value, path);
    case "array":
      return Array.isArray(value) && def.element
        ? value.flatMap((item, i) =>
            unknownParamKeys(def.element as z.ZodType, item, `${path}[${i}]`),
          )
        : [];
    case "tuple":
      return Array.isArray(value) && def.items
        ? def.items.flatMap((item, i) =>
            unknownParamKeys(item, value[i], `${path}[${i}]`),
          )
        : [];
    case "record":
      return isRecord(value) && def.valueType
        ? Object.entries(value).flatMap(([key, item]) =>
            unknownParamKeys(def.valueType as z.ZodType, item, join(path, key)),
          )
        : [];
    case "union":
      return unknownUnionKeys(def.options ?? [], value, path);
    case "intersection":
      return unknownIntersectionKeys(def, value, path);
    case "pipe":
      return def.in ? unknownParamKeys(def.in, value, path) : [];
    case "lazy":
      return def.getter ? unknownParamKeys(def.getter(), value, path) : [];
    default:
      return [];
  }
}

function join(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

function unknownObjectKeys(
  def: ZodDefLike,
  value: unknown,
  path: string,
): string[] {
  if (!isRecord(value) || !def.shape) return [];
  const shape = def.shape;
  // A catch-all other than `never` (strict objects) lets extra keys through.
  const allowsExtra =
    def.catchall !== undefined && defOf(def.catchall).type !== "never";
  return Object.entries(value).flatMap(([key, item]) => {
    const field = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (field) return unknownParamKeys(field, item, join(path, key));
    return allowsExtra ? [] : [join(path, key)];
  });
}

/** The branch the value parses as decides; a value no branch accepts is the
 *  parse's to refuse, not this check's. */
function unknownUnionKeys(
  options: readonly z.ZodType[],
  value: unknown,
  path: string,
): string[] {
  let first: string[] | undefined;
  for (const option of options) {
    if (!option.safeParse(value).success) continue;
    const keys = unknownParamKeys(option, value, path);
    if (keys.length === 0) return [];
    first ??= keys;
  }
  return first ?? [];
}

/** A key either side declares is known. */
function unknownIntersectionKeys(
  def: ZodDefLike,
  value: unknown,
  path: string,
): string[] {
  if (!def.left || !def.right) return [];
  const right = new Set(unknownParamKeys(def.right, value, path));
  return unknownParamKeys(def.left, value, path).filter((key) =>
    right.has(key),
  );
}

/** The refusal text, naming every unknown key. A `cpId` inside `params` gets
 *  the hint the facade's own "missing cpId" refusal gives. */
export function describeUnknownParams(keys: readonly string[]): string {
  const quoted = keys.map((key) => `"${key}"`).join(", ");
  const head = `unknown ${keys.length === 1 ? "param" : "params"} ${quoted}`;
  return keys.includes("cpId")
    ? `${head}: cpId belongs beside "method", not inside "params"`
    : head;
}

/**
 * `rawParams` with the lenient flag taken off, and whether it was set. A
 * value that is not an object is returned as is.
 */
export function takeLenientFlag(rawParams: unknown): {
  readonly params: unknown;
  readonly lenient: boolean;
} {
  if (!isRecord(rawParams) || !Object.hasOwn(rawParams, LENIENT_PARAMS_KEY)) {
    return { params: rawParams, lenient: false };
  }
  const { [LENIENT_PARAMS_KEY]: flag, ...rest } = rawParams;
  return { params: rest, lenient: flag === true };
}

/**
 * The one entry point the surfaces call: the params with the lenient flag
 * taken off, and the refusal naming the unknown keys (none when there are
 * none, or the request asked to be lenient).
 */
export function strictParams(
  schema: z.ZodType,
  rawParams: unknown,
): { readonly params: unknown; readonly refusal: string | undefined } {
  const { params, lenient } = takeLenientFlag(rawParams);
  const keys = lenient ? [] : unknownParamKeys(schema, params);
  return {
    params,
    refusal: keys.length > 0 ? describeUnknownParams(keys) : undefined,
  };
}
