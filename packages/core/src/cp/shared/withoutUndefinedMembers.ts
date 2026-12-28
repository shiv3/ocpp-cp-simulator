// The station's payloads as JSON writes them, for the SDK codec and the SDK
// validator, which refuse an `undefined` member where JSON drops it. Moved here
// from the transport codec so the application layer (behavior responses) can
// validate what the frame would carry.
import type { Payload } from "@open-ocpp-stack/ocpp-ts/wire";

/** The SDK's `Payload`: an object whose prototype is `Object.prototype` or
 *  null, as `encodeFrame` checks it. */
export function isPayload(value: unknown): value is Payload {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * How deep {@link withoutUndefinedMembers} looks. No OCPP payload nests
 * anywhere near it; past it, a value is handed to the SDK as it is, which
 * accepts it when it holds no `undefined` and refuses it otherwise.
 */
export const NORMALIZE_DEPTH_LIMIT = 256;

/**
 * The station's payloads with every object member whose value is `undefined`
 * left out, as `JSON.stringify` always wrote them. The station's builders set
 * optional members to `undefined` (a BootNotification's
 * `chargingStation.modem`, a 1.6 `idTag`); the SDK refuses such a member
 * rather than drop it silently. This is the only difference from the SDK's
 * own rules that the station keeps, on purpose, and it changes no byte that
 * JSON wrote. Everything else is left for the SDK to refuse, where
 * `JSON.stringify` would have rewritten it:
 *
 * - an `undefined` array element or a hole (JSON writes `null`);
 * - a `Date`, a class instance or a plain object with a `toJSON` (JSON
 *   writes what `toJSON` returns): only plain objects are walked, and the
 *   SDK refuses a callable `toJSON` wherever it is;
 * - a cycle (JSON throws): at the first object met again on its own path,
 *   the whole payload is returned as it is, unwalked.
 *
 * Total: it never throws, at any depth (beyond
 * {@link NORMALIZE_DEPTH_LIMIT} it stops copying). Only the branches that
 * hold an `undefined` member are copied, so a payload without one is
 * returned as it is.
 */
export function withoutUndefinedMembers<T>(value: T): T {
  try {
    return normalize(value, new Set(), 0) as T;
  } catch (error) {
    if (error === CYCLE) return value;
    throw error;
  }
}

/** Thrown inside {@link normalize} at the first cycle: the payload cannot be
 *  encoded, so it is not walked further (a cycle shared by many siblings
 *  would otherwise be walked once per path to it). */
const CYCLE = Symbol("cycle");

function normalize(value: unknown, path: Set<object>, depth: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (path.has(value)) throw CYCLE;
  if (depth >= NORMALIZE_DEPTH_LIMIT) return value;
  const isArray = Array.isArray(value);
  if (!isArray && !isPayload(value)) return value;
  path.add(value);
  try {
    if (isArray) {
      let copy: unknown[] | undefined;
      value.forEach((element: unknown, index) => {
        const cleaned = normalize(element, path, depth + 1);
        if (cleaned !== element) (copy ??= value.slice())[index] = cleaned;
      });
      return copy ?? value;
    }
    let copy: Record<string, unknown> | undefined;
    for (const key of Object.keys(value)) {
      const member: unknown = value[key];
      if (member === undefined) {
        copy ??= { ...value };
        delete copy[key];
        continue;
      }
      const cleaned = normalize(member, path, depth + 1);
      if (cleaned !== member) (copy ??= { ...value })[key] = cleaned;
    }
    return copy ?? value;
  } finally {
    path.delete(value);
  }
}
