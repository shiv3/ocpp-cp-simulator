import { isFromReference } from "../resolveFrom";

/**
 * Where a node resolves `{ "$from": … }` (scenario engine audit SCN-08):
 * anywhere inside these fields of these node types. Loop `until` values are
 * on edges and resolved there; a `switch`'s `cases` refuse a `$from` with
 * their own message.
 */
const FROM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ocppCall: ["payload"],
  callResponse: ["payload"],
  notify: ["requestId"],
  setState: ["value"],
  switch: ["value", "cases"],
};

function fromPath(value: unknown, path: string): string | undefined {
  if (isFromReference(value)) return path;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = fromPath(item, `${path}.${i}`);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const found = fromPath(item, `${path}.${key}`);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * The first field of `data` that holds a `$from` the node would not resolve
 * (it used to reach the station as the object `{ "$from": "…" }`), as a
 * dotted path such as `tagId` or `payload.idTag`; `undefined` when there is
 * none.
 */
export function unresolvedFromPath(
  type: string | undefined,
  data: unknown,
): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const resolved = FROM_FIELDS[type ?? ""] ?? [];
  for (const [key, value] of Object.entries(data)) {
    if (resolved.includes(key)) continue;
    const found = fromPath(value, key);
    if (found) return found;
  }
  return undefined;
}

/** The error a node with an unresolved `$from` fails the run with. */
export function unresolvedFromMessage(type: string, path: string): string {
  return (
    `${type}: "$from" in ${path} is not resolved there; "$from" works in ` +
    "ocppCall and callResponse payload, notify requestId, switch value, " +
    "setState value and loop until"
  );
}
