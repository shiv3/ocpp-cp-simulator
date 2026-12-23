// #111 / #1162: a machine-readable description of the daemon's control plane,
// generated from the zod contracts, so a harness in another language can
// validate what it sends and receives without reading TypeScript.
//
// Pure and deterministic: the same contracts give byte-identical output. The
// checked-in copy is `packages/contracts/schema/control-plane.schema.json`;
// `scripts/control-plane-schema.ts --check` (and a test) fail when it is stale.
//
// Layout: one JSON Schema document (draft-07). `definitions` holds each
// method's parameters (`<method>.params`, what a client sends) and result
// (`<method>.result`, what the daemon answers), the shared shapes
// (`input.*` / `output.*`), the `rpc` request/ack envelope and the `event`
// push envelope. `x-methods` lists the methods in contract order with a
// reference to each one's parameters and result.

import { z } from "zod";

import { CONTROL_PLANE_CONTRACT_VERSION } from "./contractVersion";
import { eventEnvelopeSchema } from "./envelope";
import { rpcAckSchema, rpcRequestSchema } from "./errors";
import {
  cliEventWireSchema,
  cpListItemSchema,
  simulatorConfigInputSchema,
  statusWireSchema,
  wireCpConfigSchema,
  wireSimulatorConfigSchema,
} from "./events";
import {
  EXPLICIT_METHODS,
  METHODS,
  blueprintSchema,
  createParamsSchema,
  fleetTemplateSchema,
} from "./methods";

export const CONTROL_PLANE_SCHEMA_ID =
  "https://github.com/shiv3/ocpp-cp-simulator/packages/contracts/schema/control-plane.schema.json";

type JsonSchema = Record<string, unknown>;

/**
 * Shapes many methods share, emitted once each and referenced by `$ref`, so
 * a charge point's configuration is not repeated in every method that
 * carries it. Named by direction: `input.*` is what a client sends,
 * `output.*` what the daemon answers or pushes (they differ in defaults and
 * optionality).
 */
const INPUT_COMPONENTS: Record<string, z.ZodType> = {
  CreateParams: createParamsSchema,
  Blueprint: blueprintSchema,
  FleetTemplate: fleetTemplateSchema,
  SimulatorConfig: simulatorConfigInputSchema,
};
const OUTPUT_COMPONENTS: Record<string, z.ZodType> = {
  CpListItem: cpListItemSchema,
  WireCpConfig: wireCpConfigSchema,
  StatusWire: statusWireSchema,
  CliEvent: cliEventWireSchema,
  Blueprint: blueprintSchema,
  FleetTemplate: fleetTemplateSchema,
  SimulatorConfig: wireSimulatorConfigSchema,
};

export interface ControlPlaneMethodEntry {
  method: string;
  /** Routed by name to a daemon handler (`EXPLICIT_METHODS`) rather than to
   *  a charge point; the others need the request's `cpId`. */
  explicit: boolean;
  /** Only over Socket.IO (not MCP `call_method`). */
  socketOnly: boolean;
  params: { $ref: string };
  result: { $ref: string };
}

const SOCKET_ONLY = new Set(["events.subscribe", "events.unsubscribe"]);

const ref = (id: string) => ({ $ref: `#/definitions/${id}` });

/** One direction's definitions: components, then each entry under its id. */
class Side {
  private readonly registry = z.registry<{ id: string }>();
  private readonly ids = new Map<z.ZodType, string>();

  constructor(
    private readonly io: "input" | "output",
    components: Record<string, z.ZodType>,
  ) {
    for (const [name, schema] of Object.entries(components)) {
      this.register(schema, `${io}.${name}`);
    }
  }

  /** The id `schema` is emitted under. A shared component is referenced as
   *  is; anything else gets its own entry (cloned, because one zod object
   *  is registered under one id and several methods share e.g. `{}`). */
  add(schema: z.ZodType, id: string): string {
    const known = this.ids.get(schema);
    if (known?.startsWith(`${this.io}.`)) return known;
    this.register(known ? schema.clone() : schema, id);
    return id;
  }

  private register(schema: z.ZodType, id: string): void {
    this.registry.add(schema, { id });
    if (!this.ids.has(schema)) this.ids.set(schema, id);
  }

  definitions(): Record<string, JsonSchema> {
    const { schemas } = z.toJSONSchema(this.registry, {
      target: "draft-7",
      io: this.io,
      // A refinement or transform zod cannot express is described by its
      // base shape; the daemon still enforces it. Nothing fails to export.
      unrepresentable: "any",
      uri: (id) => `#/definitions/${id}`,
    });
    const out: Record<string, JsonSchema> = {};
    for (const [id, schema] of Object.entries(schemas)) {
      // One document: `$schema` once at the top, no per-entry `$id`.
      const { $schema: _schema, $id: _id, ...rest } = schema as JsonSchema;
      out[id] = rest;
    }
    return out;
  }
}

export function buildControlPlaneSchema(): JsonSchema {
  const input = new Side("input", INPUT_COMPONENTS);
  const output = new Side("output", OUTPUT_COMPONENTS);
  input.add(rpcRequestSchema, "rpc.request");
  output.add(rpcAckSchema, "rpc.ack");
  output.add(eventEnvelopeSchema, "event.envelope");

  const explicit = new Set<string>(EXPLICIT_METHODS);
  const methods: ControlPlaneMethodEntry[] = [];
  for (const [method, entry] of Object.entries(METHODS)) {
    methods.push({
      method,
      explicit: explicit.has(method),
      socketOnly: SOCKET_ONLY.has(method),
      params: ref(input.add(entry.params, `${method}.params`)),
      result: ref(output.add(entry.result, `${method}.result`)),
    });
  }
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: CONTROL_PLANE_SCHEMA_ID,
    title: "OCPP CP Simulator control plane",
    description:
      "Generated from packages/contracts by scripts/control-plane-schema.ts; do not edit. " +
      'Socket.IO: emit "rpc" with rpc.request and receive rpc.ack, whose result matches the ' +
      'method\'s result; pushes arrive as "event" with event.envelope.',
    "x-contractVersion": CONTROL_PLANE_CONTRACT_VERSION,
    "x-methods": methods,
    definitions: { ...input.definitions(), ...output.definitions() },
  };
}

/** The file's exact text: two-space JSON and a final newline. */
export function renderControlPlaneSchema(): string {
  return `${JSON.stringify(buildControlPlaneSchema(), null, 2)}\n`;
}
