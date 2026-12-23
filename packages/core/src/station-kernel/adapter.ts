import type { Command, KernelEvent } from "./commands";
import type { StationDocument, StationPolicy } from "./document";

/** JSON, as an adapter's state and a wire payload must be. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };

/** A CALL the station sends. `ref` is the adapter's own note for the answer
 *  (which session, which token); it never reaches the wire. */
export interface WireCall {
  readonly action: string;
  readonly payload: Json;
  readonly ref?: Json;
}

export interface Encoded<S> {
  readonly state: S;
  readonly calls: readonly WireCall[];
}

export interface Decoded<S> {
  readonly state: S;
  readonly commands: readonly Command[];
}

/**
 * One OCPP version, as three pure functions over the adapter's own JSON state
 * (what only this version needs: the last status sent, a seqNo, the id the
 * CSMS assigned). The kernel imports nothing from here; an adapter imports the
 * kernel's commands and events and no other adapter (the one exception is the
 * 2.0.1 adapter's compatibility option, which reads the 1.6 status projection
 * to reproduce today's notification cadence).
 */
export interface ProtocolAdapter<S extends Json = Json> {
  readonly version: string;
  /** The rules of this version a station starts from. */
  readonly defaultPolicy: StationPolicy;
  init(doc: StationDocument): S;
  /** Kernel event to the CALLs it becomes on this version, in wire order. */
  encode(state: S, event: KernelEvent): Encoded<S>;
  /** The answer to one of our CALLs, as commands for the kernel. */
  decodeResult(state: S, call: WireCall, payload: Json, at: number): Decoded<S>;
}

export const iso = (at: number): string => new Date(at).toISOString();

export const flatKey = (evseId: number, connectorId: number): string =>
  `${evseId}:${connectorId}`;

export function field(payload: Json, ...path: string[]): Json | undefined {
  let value: Json | undefined = payload;
  for (const key of path) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    value = (value as { readonly [key: string]: Json })[key];
  }
  return value;
}
