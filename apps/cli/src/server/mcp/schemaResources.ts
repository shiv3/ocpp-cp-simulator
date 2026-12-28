import type { McpServer } from "mcp-lite";
import { SCHEMA_FILES, SCHEMA_NOTICE } from "./ocppSchemaFiles";

/**
 * #613: the OCA JSON Schemas of every OCPP message as MCP resources, so an
 * agent can read the schema of a message before it builds a `send_ocpp_call`
 * payload.
 *
 * The content is the text of the file the ocpp-ts SDK ships under `schemas/`,
 * byte for byte: the schemas are redistributed unmodified, so nothing is
 * parsed and re-serialized on the way (`./ocppSchemaFiles` re-exports a
 * generated module of string literals, the installed SDK's files byte for
 * byte: `bun run gen:mcp-schemas`). The URI is built from the file name. Every read also returns the
 * SDK's `schemas/NOTICE.md` as a second content item, and every resource's
 * description names the Open Charge Alliance and that notice, which states
 * per version where each set comes from and what license it carries: the
 * 1.6 and 2.0.1 files state none, so no single license is claimed for all.
 */

export const OCPP_SCHEMA_VERSIONS = ["v16", "v201", "v21"] as const;
export type OcppSchemaVersion = (typeof OCPP_SCHEMA_VERSIONS)[number];

const VERSION_LABEL: Record<OcppSchemaVersion, string> = {
  v16: "OCPP 1.6",
  v201: "OCPP 2.0.1",
  v21: "OCPP 2.1",
};

export const OCPP_SCHEMA_NOTICE_URI = "ocpp-schema://NOTICE";

/** Verbatim text of the SDK's `schemas/NOTICE.md`. */
export const OCPP_SCHEMA_NOTICE = SCHEMA_NOTICE;

/** The license the notice links for the sets that carry CC BY-ND 4.0. */
export const OCPP_SCHEMA_LICENSE_URL =
  "https://creativecommons.org/licenses/by-nd/4.0/";

/** One line of attribution, repeated in every resource description. */
const ATTRIBUTION = `© Open Charge Alliance, unmodified; source and license per version in ${OCPP_SCHEMA_NOTICE_URI}`;

export interface OcppSchemaEntry {
  version: OcppSchemaVersion;
  /** OCPP action name, e.g. `BootNotification`. */
  action: string;
  direction: "request" | "response";
  uri: string;
  /** The SDK file's text, unmodified. */
  text: string;
}

export function schemaUri(
  version: string,
  action: string,
  direction: "request" | "response",
): string {
  return `ocpp-schema://${version}/${action}/${direction}`;
}

/**
 * The action and direction a schema file is for. 2.x names both halves
 * `<Action>Request.json` and `<Action>Response.json`; 1.6 names a request
 * after its action alone (`Authorize.json`).
 */
function messageOf(file: string): {
  action: string;
  direction: "request" | "response";
} {
  const base = file.slice(0, -".json".length);
  if (base.endsWith("Response"))
    return { action: base.slice(0, -"Response".length), direction: "response" };
  if (base.endsWith("Request"))
    return { action: base.slice(0, -"Request".length), direction: "request" };
  return { action: base, direction: "request" };
}

/** Every schema, ordered by version, then action, then direction. */
export function listOcppSchemas(): OcppSchemaEntry[] {
  const entries: OcppSchemaEntry[] = [];
  for (const [path, text] of Object.entries(SCHEMA_FILES)) {
    const [version, file] = path.split("/") as [OcppSchemaVersion, string];
    const { action, direction } = messageOf(file);
    entries.push({
      version,
      action,
      direction,
      uri: schemaUri(version, action, direction),
      text,
    });
  }
  return entries.sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
}

export function registerSchemaResources(mcp: McpServer): void {
  mcp.resource(
    OCPP_SCHEMA_NOTICE_URI,
    {
      name: "OCPP JSON Schemas: license notice",
      description: `Attribution and license of the OCPP JSON Schemas served as resources: ${ATTRIBUTION}.`,
      mimeType: "text/plain",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          type: "text",
          text: OCPP_SCHEMA_NOTICE,
          mimeType: "text/plain",
        },
      ],
    }),
  );

  for (const entry of listOcppSchemas()) {
    mcp.resource(
      entry.uri,
      {
        name: `${VERSION_LABEL[entry.version]} ${entry.action} ${entry.direction}`,
        description: `JSON Schema, ${ATTRIBUTION}.`,
        mimeType: "application/schema+json",
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            type: "text",
            text: entry.text,
            mimeType: "application/schema+json",
          },
          {
            uri: OCPP_SCHEMA_NOTICE_URI,
            type: "text",
            text: OCPP_SCHEMA_NOTICE,
            mimeType: "text/plain",
          },
        ],
      }),
    );
  }
}
