import { parseOcppVersion } from "../../../domain/types/OcppVersion";
import { defaultPayloadFromSchema } from "./defaultPayload";
import { getOcppCallCatalog } from "./ocppCallCatalog";
import {
  SCHEMA_SETS,
  schemaOf,
  type SchemaSet,
} from "../../../shared/ocppSchemaSets";

/**
 * What the station may be told to answer a CSMS-initiated CALL with, per
 * OCPP-J version: the CSMS→station actions, each action's CALLRESULT schema,
 * the smallest schema-valid CALLRESULT, and the values of its top-level
 * `status` field when it has one. Browser-safe (static schema imports); the
 * console builds its response-override form from it (NEED-02).
 */
export interface InboundAnswerCatalog {
  /** CSMS-initiated actions of the version, sorted. DataTransfer is listed:
   *  it goes both ways. */
  readonly actions: readonly string[];
  /** The vendored CALLRESULT schema of `action`, or null. */
  responseSchema(action: string): object | null;
  /** The smallest CALLRESULT payload the response schema accepts. */
  defaultAnswer(action: string): unknown;
  /** The enum of the response's top-level `status`; empty when the response
   *  has no such field (an override of mode `status` cannot answer it). */
  statuses(action: string): readonly string[];
}

type Version = "V16" | "V201" | "V21";

interface SchemaNode {
  $ref?: string;
  enum?: unknown[];
  properties?: Record<string, SchemaNode>;
  definitions?: Record<string, SchemaNode>;
}

function statusEnum(schema: object | null): readonly string[] {
  if (schema === null) return [];
  const root = schema as SchemaNode;
  let node = root.properties?.status;
  const prefix = "#/definitions/";
  if (node?.$ref?.startsWith(prefix)) {
    node = root.definitions?.[node.$ref.slice(prefix.length)];
  }
  return Array.isArray(node?.enum)
    ? node.enum.filter((v): v is string => typeof v === "string")
    : [];
}

function buildCatalog(
  set: SchemaSet,
  stationInitiated: ReadonlySet<string>,
): InboundAnswerCatalog {
  const actions = Object.keys(set.request)
    .filter(
      (action) => action === "DataTransfer" || !stationInitiated.has(action),
    )
    .sort();
  const listed = new Set(actions);
  const responseSchema = (action: string): object | null =>
    listed.has(action) ? schemaOf(set, "response", action) : null;
  return {
    actions,
    responseSchema,
    defaultAnswer: (action) => {
      const schema = responseSchema(action);
      return schema ? defaultPayloadFromSchema(schema) : {};
    },
    statuses: (action) => statusEnum(responseSchema(action)),
  };
}

function stationSide(version: string): ReadonlySet<string> {
  const catalog = getOcppCallCatalog(version);
  return new Set([
    ...(catalog?.actions ?? []),
    ...(catalog?.sendActions ?? []),
  ]);
}

const CATALOGS: Partial<Record<Version, InboundAnswerCatalog>> = {};

function cached(
  version: Version,
  build: () => InboundAnswerCatalog,
): InboundAnswerCatalog {
  return (CATALOGS[version] ??= build());
}

/** The catalog for an OCPP-J version; null for SOAP versions. */
export function getInboundAnswerCatalog(
  ocppVersion: string,
): InboundAnswerCatalog | null {
  switch (parseOcppVersion(ocppVersion)) {
    case "OCPP-1.6J":
      return cached("V16", () =>
        buildCatalog(SCHEMA_SETS.V16, stationSide("OCPP-1.6J")),
      );
    case "OCPP-2.0.1":
      return cached("V201", () =>
        buildCatalog(SCHEMA_SETS.V201, stationSide("OCPP-2.0.1")),
      );
    case "OCPP-2.1":
      return cached("V21", () =>
        buildCatalog(SCHEMA_SETS.V21, stationSide("OCPP-2.1")),
      );
    default:
      return null;
  }
}
