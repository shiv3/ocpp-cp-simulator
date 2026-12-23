/**
 * Field metadata for the Expert CALL form (#1084): a small, pure adapter over
 * the vendored OCA request schemas (JSON Schema draft-06 as the OCPP 1.6 /
 * 2.0.1 / 2.1 files use it: local `#/definitions/…` refs, objects, arrays,
 * enums, scalars, `date-time`, numeric and length bounds).
 *
 * It only DESCRIBES a schema position and edits a JSON value by path. It never
 * validates (the codec's own check does that, see `errorsByPointer`) and never
 * normalises: a value the schema does not describe is reported as such, and
 * `setAt` / `removeAt` touch exactly the path they are given, so unknown
 * fields, `customData` and deliberately invalid values survive every edit.
 * No React in here.
 */

export type JsonPath = ReadonlyArray<string | number>;
export type JsonSchemaNode = Readonly<Record<string, unknown>>;

export type FieldKind =
  | "object"
  | "array"
  | "enum"
  | "boolean"
  | "integer"
  | "number"
  | "string"
  | "date-time"
  /** A schema shape the form does not model (multi-type, unions, no type). */
  | "unsupported";

export interface PropertyMeta {
  readonly name: string;
  readonly required: boolean;
  /** The property's schema as written (may be a `$ref`). */
  readonly schema: JsonSchemaNode;
}

export interface FieldMeta {
  readonly kind: FieldKind;
  /** Trimmed schema description, if any. */
  readonly description?: string;
  readonly enumValues?: readonly unknown[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly multipleOf?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  /** Declared properties of an object, in schema order. */
  readonly properties?: readonly PropertyMeta[];
  /** Item schema of an array (as written). */
  readonly items?: JsonSchemaNode;
}

const DEFINITIONS_PREFIX = "#/definitions/";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Follow `$ref` chains to the schema they name. A ref that cannot be
 *  resolved, or a ref cycle, stops at the last schema reached. */
export function resolveSchema(
  root: JsonSchemaNode,
  schema: JsonSchemaNode,
): JsonSchemaNode {
  const seen = new Set<string>();
  let current = schema;
  for (;;) {
    const ref = current.$ref;
    if (typeof ref !== "string" || seen.has(ref)) return current;
    seen.add(ref);
    if (!ref.startsWith(DEFINITIONS_PREFIX)) return current;
    const definitions = root.definitions;
    const target = isRecord(definitions)
      ? definitions[ref.slice(DEFINITIONS_PREFIX.length)]
      : undefined;
    if (!isRecord(target)) return current;
    current = target;
  }
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** What kind of control a schema position gets, plus its bounds. Resolution is
 *  lazy (one level at a time), so a recursive schema is no problem. */
export function describeField(
  root: JsonSchemaNode,
  schema: JsonSchemaNode,
): FieldMeta {
  const s = resolveSchema(root, schema);
  const description =
    typeof s.description === "string" ? s.description.trim() : undefined;
  const bounds = {
    description: description || undefined,
    minimum: num(s.minimum),
    maximum: num(s.maximum),
    multipleOf: num(s.multipleOf),
    minLength: num(s.minLength),
    maxLength: num(s.maxLength),
    minItems: num(s.minItems),
    maxItems: num(s.maxItems),
  };

  if (Array.isArray(s.enum) && s.enum.length > 0) {
    return { ...bounds, kind: "enum", enumValues: s.enum };
  }
  if (s.oneOf || s.anyOf || s.allOf || Array.isArray(s.type)) {
    return { ...bounds, kind: "unsupported" };
  }
  const type =
    typeof s.type === "string"
      ? s.type
      : isRecord(s.properties)
        ? "object"
        : undefined;
  switch (type) {
    case "object": {
      const required = new Set(
        Array.isArray(s.required)
          ? s.required.filter((r): r is string => typeof r === "string")
          : [],
      );
      const properties = isRecord(s.properties)
        ? Object.entries(s.properties)
            .filter((entry): entry is [string, Record<string, unknown>] =>
              isRecord(entry[1]),
            )
            .map(([name, schema]) => ({
              name,
              required: required.has(name),
              schema,
            }))
        : [];
      return { ...bounds, kind: "object", properties };
    }
    case "array":
      return {
        ...bounds,
        kind: "array",
        items: isRecord(s.items) ? s.items : undefined,
      };
    case "integer":
    case "number":
    case "boolean":
      return { ...bounds, kind: type };
    case "string":
      return {
        ...bounds,
        kind: s.format === "date-time" ? "date-time" : "string",
      };
    default:
      return { ...bounds, kind: "unsupported" };
  }
}

/** The schema of a property / item reached from `meta`, or undefined when the
 *  schema does not declare it. */
export function childSchema(
  meta: FieldMeta,
  key: string | number,
): JsonSchemaNode | undefined {
  if (meta.kind === "object" && typeof key === "string") {
    return meta.properties?.find((p) => p.name === key)?.schema;
  }
  if (meta.kind === "array" && typeof key === "number") return meta.items;
  return undefined;
}

export type Unrepresentable =
  | { reason: "wrongType"; expected: string; actual: string }
  | { reason: "notInEnum" }
  | { reason: "unsupported" };

export function jsonTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * Why the form cannot show `value` with the control `meta` asks for, or null
 * when it can. A value that is merely schema-INVALID but of the right shape
 * (too long, out of range, wrong format) is representable: the form shows it
 * as it is and the validator's message says what is wrong.
 */
export function unrepresentable(
  meta: FieldMeta,
  value: unknown,
): Unrepresentable | null {
  switch (meta.kind) {
    case "unsupported":
      return { reason: "unsupported" };
    case "enum":
      return meta.enumValues?.some((v) => Object.is(v, value))
        ? null
        : typeof value === "string"
          ? { reason: "notInEnum" }
          : {
              reason: "wrongType",
              expected: "enum",
              actual: jsonTypeOf(value),
            };
    case "integer":
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? null
        : {
            reason: "wrongType",
            expected: "number",
            actual: jsonTypeOf(value),
          };
    case "boolean":
      return typeof value === "boolean"
        ? null
        : {
            reason: "wrongType",
            expected: "boolean",
            actual: jsonTypeOf(value),
          };
    case "string":
    case "date-time":
      return typeof value === "string"
        ? null
        : {
            reason: "wrongType",
            expected: "string",
            actual: jsonTypeOf(value),
          };
    case "object":
      return isRecord(value)
        ? null
        : {
            reason: "wrongType",
            expected: "object",
            actual: jsonTypeOf(value),
          };
    case "array":
      return Array.isArray(value)
        ? null
        : { reason: "wrongType", expected: "array", actual: jsonTypeOf(value) };
  }
}

/** Keys of an object value the schema does not declare, in document order. */
export function undeclaredKeys(
  meta: FieldMeta,
  value: Record<string, unknown>,
): string[] {
  const declared = new Set((meta.properties ?? []).map((p) => p.name));
  return Object.keys(value).filter((k) => !declared.has(k));
}

/**
 * The smallest valid value for a schema position, for "add field" / "add
 * item": required properties only, first enum value, minimum, current time for
 * a `date-time`. Built on the codec's own `defaultPayloadFromSchema` (passed
 * in, so this module imports nothing) by handing it the position together with
 * the root's definitions.
 */
export function defaultFor(
  root: JsonSchemaNode,
  schema: JsonSchemaNode,
  defaultPayloadFromSchema: (schema: object) => unknown,
): unknown {
  try {
    return defaultPayloadFromSchema({
      ...schema,
      definitions: root.definitions,
    });
  } catch {
    // A schema that recurses through required properties has no finite
    // smallest value; an empty object is the honest starting point.
    return {};
  }
}

// ---------------------------------------------------------------- JSON paths

export function getAt(value: unknown, path: JsonPath): unknown {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === "number") {
      current = current[key];
    } else if (isRecord(current) && typeof key === "string") {
      current = current[key];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Whether `path` names an existing property / item (absent is not undefined
 *  and not null: `{ "a": null }` has `a`). */
export function hasAt(value: unknown, path: JsonPath): boolean {
  if (path.length === 0) return true;
  const parent = getAt(value, path.slice(0, -1));
  const key = path[path.length - 1];
  if (Array.isArray(parent) && typeof key === "number") {
    return key >= 0 && key < parent.length;
  }
  return (
    isRecord(parent) &&
    typeof key === "string" &&
    Object.prototype.hasOwnProperty.call(parent, key)
  );
}

/** A copy of `value` with `next` at `path`; everything else is shared as is.
 *  A new key goes last; an existing key keeps its place. */
export function setAt(value: unknown, path: JsonPath, next: unknown): unknown {
  if (path.length === 0) return next;
  const [key, ...rest] = path;
  if (typeof key === "number") {
    const list = Array.isArray(value) ? [...value] : [];
    list[key] = setAt(list[key], rest, next);
    return list;
  }
  const record = isRecord(value) ? { ...value } : {};
  record[key] = setAt(record[key], rest, next);
  return record;
}

/** A copy of `value` without the property / item at `path`. */
export function removeAt(value: unknown, path: JsonPath): unknown {
  if (path.length === 0) return value;
  const [key, ...rest] = path;
  if (rest.length > 0) {
    const child = getAt(value, [key]);
    return setAt(value, [key], removeAt(child, rest));
  }
  if (Array.isArray(value) && typeof key === "number") {
    return value.filter((_, i) => i !== key);
  }
  if (isRecord(value) && typeof key === "string") {
    const { [key]: _removed, ...others } = value;
    return others;
  }
  return value;
}

const escapePointer = (segment: string | number) =>
  String(segment).replace(/~/g, "~0").replace(/\//g, "~1");

/** RFC 6901 pointer of a path, the form the validator reports (`/a/0/b`);
 *  the root is "". */
export function toPointer(path: JsonPath): string {
  return path.map((s) => `/${escapePointer(s)}`).join("");
}

/** Dotted path for people: `transactionInfo.meterValue[0].timestamp`. */
export function displayPath(path: JsonPath): string {
  return path.reduce<string>(
    (out, s) =>
      typeof s === "number" ? `${out}[${s}]` : out ? `${out}.${s}` : s,
    "",
  );
}

/**
 * Splits the codec's warning (`Outgoing X failed v16 schema validation: /a/b
 * must be integer; must have required property 'c'`) into messages per JSON
 * pointer, so the form can put each next to its field. It only re-reads the
 * text the existing validator produced; it checks nothing itself. A message
 * without a pointer belongs to the root. Anything unparsable stays under "".
 */
export function errorsByPointer(warning: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!warning) return out;
  const marker = "schema validation: ";
  const at = warning.indexOf(marker);
  const body = at >= 0 ? warning.slice(at + marker.length) : warning;
  for (const part of body.split("; ")) {
    const match = /^(\/\S*)\s+(.*)$/s.exec(part.trim());
    const pointer = match ? match[1] : "";
    const message = match ? match[2] : part.trim();
    if (!message) continue;
    out.set(pointer, [...(out.get(pointer) ?? []), message]);
  }
  return out;
}
