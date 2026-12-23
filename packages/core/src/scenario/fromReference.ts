/**
 * The `$from` reference syntax of the scenario format (schema 1.5+): the
 * pure helpers that recognise a reference. Resolving one against a run lives
 * in `cp/application/scenario/resolveFrom.ts`, which re-exports these.
 */

/** A whole value that reads from a root: `{ "$from": "call.payload.requestId" }`. */
export function isFromReference(value: unknown): value is { $from: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === "$from" &&
    typeof (value as { $from: unknown }).$from === "string"
  );
}

/** Whether `value` holds a `{ "$from": "<root>.…" }` anywhere. */
export function containsRootReference(value: unknown, root: string): boolean {
  if (isFromReference(value)) return value.$from.split(".")[0] === root;
  if (Array.isArray(value))
    return value.some((v) => containsRootReference(v, root));
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((v) => containsRootReference(v, root));
  }
  return false;
}

/** Whether `value` holds a `{ "$from": "call.…" }` anywhere
 *  {@link resolveFromExchange} would resolve it, i.e. whether resolving it
 *  needs the CALL the branch took over. The other roots (`charger`,
 *  `connector`, `state`) read the station or the run and need no CALL. */
export function containsCallReference(value: unknown): boolean {
  if (isFromReference(value)) return value.$from.split(".")[0] === "call";
  if (Array.isArray(value)) return value.some(containsCallReference);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some(containsCallReference);
  }
  return false;
}
