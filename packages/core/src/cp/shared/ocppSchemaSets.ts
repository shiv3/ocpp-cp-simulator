import { schemas as v16 } from "@open-ocpp-stack/ocpp-ts/validation/v16";
import { schemas as v201 } from "@open-ocpp-stack/ocpp-ts/validation/v201";
import { schemas as v21 } from "@open-ocpp-stack/ocpp-ts/validation/v21";

/**
 * One version's OCA JSON schemas, by kind and then by action: the SDK's sets,
 * the payload validators' own (lot 9d, #1750). They replace the per-file
 * records `packages/ocpp` generated (`schemas.v16.bootNotificationRequestV16`).
 * The SDK freezes each set deeply, and this record is frozen too
 * (`__tests__/ocppSchemaSets.test.ts` walks every object): read them, never
 * change them. `SchemaSet` types only the first levels.
 */
export interface SchemaSet {
  readonly request: Readonly<Record<string, object | undefined>>;
  readonly response: Readonly<Record<string, object | undefined>>;
  /** OCPP 2.1 SEND payloads; empty before 2.1. */
  readonly send: Readonly<Record<string, object | undefined>>;
}

export const SCHEMA_SETS: Readonly<Record<"V16" | "V201" | "V21", SchemaSet>> =
  Object.freeze({ V16: v16, V201: v201, V21: v21 });

/** The schema of `action`'s `kind` payload, own entries only: `constructor`
 *  is no action. */
export function schemaOf(
  set: SchemaSet,
  kind: keyof SchemaSet,
  action: string,
): object | null {
  return Object.hasOwn(set[kind], action) ? (set[kind][action] ?? null) : null;
}
