import {
  actionCatalog,
  type ActionRole,
  type CallAction,
  type RequestOf,
  type ResponseOf,
  type SendAction,
  type SendPayloadOf,
} from "@open-ocpp-stack/ocpp-ts/model";
import {
  createValidator,
  type DiagnosticCategory,
} from "@open-ocpp-stack/ocpp-ts/validation";
import { schemas as v16 } from "@open-ocpp-stack/ocpp-ts/validation/v16";
import { schemas as v201 } from "@open-ocpp-stack/ocpp-ts/validation/v201";
import { schemas as v21 } from "@open-ocpp-stack/ocpp-ts/validation/v21";

// The validators are the SDK's (open-ocpp-stack/ocpp-ts#111, lot 4): two per
// version, over the SDK's copy of the OCA schemas. Lot 9c (#1750) moved this
// module from the generated packages/ocpp into core, with the typed guards
// that replace the generated per-action `isValid...` functions. The error code of a refused
// payload is the SDK's. One checks formats (date-time, uri), for what the
// station enforces and diagnoses: an inbound CALL (its admission and its
// error code), a CSMS reply, the 1.6-S gate. The other leaves them unchecked
// (#476), where a malformed date may be a deliberate negative test: the
// warning on a request the station sends, the response a behavior builds.

/** The OCPP-J version a payload is checked against. */
export type OcppSchemaVersion = "1.6" | "2.0.1" | "2.1";

/** Which payload of an action: its request (or 2.1 SEND), or its response. */
export type PayloadDirection = "request" | "response";

export const ocppValidatorV16 = createValidator({
  version: "1.6",
  schemas: v16,
});
export const ocppValidatorV201 = createValidator({
  version: "2.0.1",
  schemas: v201,
});
export const ocppValidatorV21 = createValidator({
  version: "2.1",
  schemas: v21,
});

/** Whether a check reads the `date-time` and `uri` formats. */
export type FormatPolicy = "check" | "ignore";

/** The validators that leave formats unchecked. */
export const ocppLenientValidatorV16 = createValidator({
  version: "1.6",
  schemas: v16,
  formats: "ignore",
});
export const ocppLenientValidatorV201 = createValidator({
  version: "2.0.1",
  schemas: v201,
  formats: "ignore",
});
export const ocppLenientValidatorV21 = createValidator({
  version: "2.1",
  schemas: v21,
  formats: "ignore",
});

/** One broken rule of a refused payload. */
export interface ValidationIssue {
  /** JSON-schema keyword: `required`, `type`, `enum`, `maxLength`, ... */
  readonly keyword: string;
  /** RFC 6901 pointer to the failing node, `""` for the payload itself. */
  readonly instancePath: string;
  readonly category: DiagnosticCategory;
  /** The pointer and the rule in words. It never quotes the payload. */
  readonly message: string;
}

/** A refused payload: the OCPP error code to answer it with, and why. */
export interface PayloadViolation {
  /** The OCPP-J error code of the version for the first issue. */
  readonly code: string;
  readonly issues: readonly ValidationIssue[];
}

const RULES: Readonly<Record<string, string>> = {
  additionalProperties: "must NOT have additional properties",
  type: "has the wrong type",
  format: "has an invalid format",
  enum: "must be equal to one of the allowed values",
  maxLength: "is longer than the schema allows",
  minItems: "has fewer items than the schema requires",
  maxItems: "has more items than the schema allows",
  minimum: "is below the schema's minimum",
  maximum: "is above the schema's maximum",
  multipleOf: "is not a multiple of the schema's step",
  maxDepth: "is nested deeper than the validator reads",
  maxIssues: "has more issues than the validator reports",
};

function message(
  instancePath: string,
  keyword: string,
  missingProperty: string | undefined,
): string {
  const rule =
    keyword === "required" && missingProperty !== undefined
      ? "must have required property '" + missingProperty + "'"
      : (RULES[keyword] ?? "breaks the " + keyword + " rule");
  return (instancePath + " " + rule).trim();
}

const SCHEMAS = { "1.6": v16, "2.0.1": v201, "2.1": v21 } as const;

function kindOf(
  version: OcppSchemaVersion,
  action: string,
  direction: PayloadDirection,
): "request" | "response" | "send" {
  if (direction === "response") return "response";
  const catalog = actionCatalog[version] as Record<
    string,
    { readonly SEND: readonly unknown[] }
  >;
  // Own entries only: `constructor` or `__proto__` is no action.
  return Object.hasOwn(catalog, action) && catalog[action]!.SEND.length > 0
    ? "send"
    : "request";
}

function hasSchema(
  version: OcppSchemaVersion,
  action: string,
  kind: "request" | "response" | "send",
): boolean {
  const byAction = (
    SCHEMAS[version] as unknown as Record<
      string,
      Readonly<Record<string, unknown>> | undefined
    >
  )[kind];
  return byAction !== undefined && Object.hasOwn(byAction, action);
}

/** Whether a schema is bundled for `action`'s `direction` payload. */
export function hasPayloadSchema(
  version: OcppSchemaVersion,
  action: string,
  direction: PayloadDirection,
): boolean {
  return hasSchema(version, action, kindOf(version, action, direction));
}

/** The validators, under one signature, by format policy and version. */
type AnyValidator = {
  validate(
    action: string,
    kind: "request" | "response" | "send",
    payload: unknown,
  ): ReturnType<typeof ocppValidatorV21.validate>;
};
const VALIDATORS: Readonly<
  Record<FormatPolicy, Readonly<Record<OcppSchemaVersion, AnyValidator>>>
> = {
  check: {
    "1.6": ocppValidatorV16 as unknown as AnyValidator,
    "2.0.1": ocppValidatorV201 as unknown as AnyValidator,
    "2.1": ocppValidatorV21,
  },
  ignore: {
    "1.6": ocppLenientValidatorV16 as unknown as AnyValidator,
    "2.0.1": ocppLenientValidatorV201 as unknown as AnyValidator,
    "2.1": ocppLenientValidatorV21,
  },
};

/**
 * Checks a payload against its schema, formats included unless `formats`
 * is `"ignore"`. Returns null when it is valid, and when no schema is
 * bundled for the action (see {@link hasPayloadSchema}). Never throws.
 */
export function payloadViolation(
  version: OcppSchemaVersion,
  action: string,
  direction: PayloadDirection,
  payload: unknown,
  formats: FormatPolicy = "check",
): PayloadViolation | null {
  const kind = kindOf(version, action, direction);
  if (!hasSchema(version, action, kind)) return null;
  const result = VALIDATORS[formats][version].validate(action, kind, payload);
  if (result.ok) return null;
  return {
    code: result.error.code,
    issues: result.error.diagnostics.map((diagnostic) => ({
      keyword: diagnostic.keyword,
      instancePath: diagnostic.instancePath,
      category: diagnostic.category,
      message: message(
        diagnostic.instancePath,
        diagnostic.keyword,
        diagnostic.missingProperty,
      ),
    })),
  };
}

/** The kind of payload a schema describes: a CALL's request or response, or
 *  an OCPP 2.1 SEND. */
export type PayloadKind = "request" | "response" | "send";

/** The SDK's type of `action`'s `kind` payload in `version`. */
export type PayloadOf<
  V extends OcppSchemaVersion,
  A extends string,
  K extends PayloadKind,
> = K extends "send"
  ? A extends SendAction<V>
    ? SendPayloadOf<V, A>
    : never
  : A extends CallAction<V, ActionRole>
    ? K extends "request"
      ? RequestOf<V, A>
      : ResponseOf<V, A>
    : never;

/** The actions of `version` that have a `kind` payload. */
type ActionWith<
  V extends OcppSchemaVersion,
  K extends PayloadKind,
> = K extends "send" ? SendAction<V> : CallAction<V, ActionRole>;

/**
 * A type guard for one payload: true when `data` is valid against the schema
 * of `action`'s `kind` payload, formats included. The guards the generator
 * wrote per action (`isValidAuthorizeRequestV16`, ...) were this with the
 * three arguments spelt in the name.
 */
export function payloadGuard<
  V extends OcppSchemaVersion,
  A extends ActionWith<V, K>,
  K extends PayloadKind,
>(
  version: V,
  action: A,
  kind: K,
): (data: unknown) => data is PayloadOf<V, A, K> {
  // Fail closed: with no schema bundled for the payload (the lean k6 bundle
  // stubs the 2.x sets empty), nothing is narrowed, whatever the validator
  // would answer for it.
  if (!hasSchema(version, action, kind)) {
    return (_data: unknown): _data is PayloadOf<V, A, K> => false;
  }
  const validator = VALIDATORS.check[version];
  return (data: unknown): data is PayloadOf<V, A, K> =>
    validator.validate(action, kind, data).ok;
}

const REQUEST_GUARDS = new Map<
  OcppSchemaVersion,
  Readonly<Record<string, (data: unknown) => boolean>>
>();

/**
 * By action, the guard of its request (or 2.1 SEND) payload, for every action
 * of `version` that has a schema for it. An action without one is left out on
 * purpose, as the generated maps left it out: its caller finds no guard and
 * treats the payload as unchecked (in the lean k6 bundle, every 2.x action).
 * Built once per version: the same guard is handed to every caller, as the
 * generated maps were.
 */
export function requestGuards(
  version: OcppSchemaVersion,
): Readonly<Record<string, (data: unknown) => boolean>> {
  const built = REQUEST_GUARDS.get(version);
  if (built !== undefined) return built;
  const validator = VALIDATORS.check[version];
  const guards: Record<string, (data: unknown) => boolean> = {};
  for (const action of Object.keys(actionCatalog[version]).sort()) {
    const kind = kindOf(version, action, "request");
    if (!hasSchema(version, action, kind)) continue;
    guards[action] = (data) => validator.validate(action, kind, data).ok;
  }
  const frozen = Object.freeze(guards);
  REQUEST_GUARDS.set(version, frozen);
  return frozen;
}
