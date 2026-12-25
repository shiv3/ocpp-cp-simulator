import { createHash } from "node:crypto";

import {
  RpcFailure,
  blueprintSchema,
  type Params,
  type Result,
} from "@ocpp-cp-simulator/contracts/index";
import { isBuiltInBlueprint } from "@ocpp-cp-simulator/core/utils/blueprints/index";
import { blueprintFromOecs } from "@ocpp-cp-simulator/core/utils/blueprints/oecs/blueprintFromOecs";
import type { RuntimeSocketIoDeps } from "../socketServer";
import { saveBlueprint } from "./cpProvisioning";
import { refuseProvidedBlueprint } from "./facadeErrors";

/**
 * `blueprint.import_oecs` (#331): convert one OECS charger model document and
 * store the result as a blueprint. The document comes in the call; the daemon
 * never fetches a URL. The SHA-256 is of the document text's UTF-8 bytes.
 *
 * A stored blueprint with the same id is replaced only with `overwrite: true`:
 * `blueprint.save` upserts, so a re-import would otherwise swap the hardware
 * under every script that instantiates that id.
 */
export function importOecsBlueprint(
  deps: RuntimeSocketIoDeps,
  params: Params<"blueprint.import_oecs">,
  today: () => string = () => new Date().toISOString().slice(0, 10),
): Result<"blueprint.import_oecs"> {
  let document: unknown;
  try {
    document = JSON.parse(params.document);
  } catch {
    throw new RpcFailure("invalid_params", "document is not JSON");
  }
  const sha256 = createHash("sha256")
    .update(Buffer.from(params.document, "utf8"))
    .digest("hex");
  const converted = blueprintFromOecs(document, {
    sha256,
    uri: params.uri ?? "blueprint.import_oecs",
    retrievedAt: today(),
    ...(params.ocppVersion ? { ocppVersion: params.ocppVersion } : {}),
    ...(params.id !== undefined ? { id: params.id } : {}),
    ...(params.name !== undefined ? { name: params.name } : {}),
  });
  if (!converted.ok) {
    const problems = converted.errors
      .map((e) => `${e.pointer || "/"}: ${e.message}`)
      .join("; ");
    const candidates = converted.candidates?.length
      ? `; candidates: ${converted.candidates.map((c) => c.ocppVersion).join(", ")}`
      : "";
    throw new RpcFailure(
      "invalid_params",
      `the OECS document cannot be converted: ${problems}${candidates}`,
    );
  }

  const { blueprint } = converted;
  if (isBuiltInBlueprint(blueprint.id)) {
    throw new RpcFailure(
      "invalid_params",
      `"${blueprint.id}" is a built-in blueprint and cannot be replaced; choose another id`,
    );
  }
  refuseProvidedBlueprint(deps.blueprints, blueprint.id, "replaced");
  const replaced = deps.blueprints
    .listStored()
    .some((b) => b.id === blueprint.id);
  if (replaced && params.overwrite !== true) {
    throw new RpcFailure(
      "invalid_params",
      `a blueprint "${blueprint.id}" is already stored; pass overwrite: true to replace it, or choose another id`,
    );
  }
  // The stored form is what the blueprint schema keeps (schemaVersion and source included).
  saveBlueprint(deps, { blueprint: blueprintSchema.parse(blueprint) });
  return {
    id: blueprint.id,
    replaced,
    warnings: converted.warnings.slice(0, 100),
    unmapped: converted.unmapped.slice(0, 1_000),
  };
}
