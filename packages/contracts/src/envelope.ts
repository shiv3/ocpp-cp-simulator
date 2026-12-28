// The socket.io wire envelopes:
//   * `rpc` request/ack  (re-exported from errors.ts)
//   * `event` push       (tagged union: kind "cp" | "registry" | "config" |
//                         "scenario-definitions" | "file-reload" |
//                         "summaries")
//   * the subscribe-ack snapshot returned atomically by `events.subscribe`
//
// The `event` union exists only at the socket emit boundary; the server-side
// EventBus envelope (`{cpId, evt}`) is unchanged.

import { z } from "zod";

import {
  ARRAY_1000,
  PER_STATION,
  SCENARIO_MAX_BYTES,
  SCENARIO_STR_256K,
  STR_64K,
  boundedObject,
} from "./limits";
import {
  cliEventWireSchema,
  cpListItemSchema,
  statusWireSchema,
  wireSimulatorConfigSchema,
} from "./events";

import { EVENT_KINDS } from "./eventKinds";
import { stationSummarySchema } from "./stationSummary";

export {
  rpcRequestSchema,
  rpcAckSchema,
  rpcErrorSchema,
  RPC_ERROR_CODES,
} from "./errors";
export type { RpcRequest, RpcAck, RpcError, RpcErrorCode } from "./errors";

const scenarioDefinitionsChangedEnvelopeSchema = z.object({
  kind: z.literal("scenario-definitions"),
  event: z.literal("scenario-definitions-changed"),
  cpId: STR_64K,
  connectorId: z.number().int().min(1).nullable(),
  definitions: ARRAY_1000(boundedObject(SCENARIO_MAX_BYTES)),
});

/**
 * A file the daemon loaded changed on disk and `--watch` re-read it (#314).
 *
 * Pushed so a console or an agent sees the edit rather than inferring it from
 * behaviour. `outcome` is the whole contract: `applied` means the new copy is
 * live, `deferred` means it parsed but the charge point is mid-session and it
 * will be installed when that session ends, and `rejected` means the file did
 * not parse and the previous good copy is untouched.
 */
const fileReloadEnvelopeSchema = z.object({
  kind: z.literal("file-reload"),
  event: z.literal("file-reloaded"),
  target: z.enum(["id-tags", "scenario"]),
  // Bounded to match the input side, not tighter. `load_scenario`'s `file` and
  // `run_scenario_file`'s `file` are `STR_64K`, and a path over 1024 characters
  // is legal under Linux's `PATH_MAX`, so a shorter bound here failed
  // validation on a reload that had already been applied: the envelope threw,
  // the manager caught it, and subscribers silently got no event for a change
  // that had happened. `--watch` now emits the *resolved absolute* path (#314),
  // which is longer than whatever the caller supplied, so the gap was wider
  // than the input contract alone suggests.
  path: STR_64K,
  cpId: STR_64K,
  connectorId: z.number().int().min(1).nullable(),
  // Bounded by the definition that carries it, not by the generic string cap:
  // a file-backed scenario gets only a minimal shape check, so an id past 64 KB
  // is accepted while the definition stays under its own size gate — and the
  // reload then applied while this envelope rejected it, swallowing the event.
  // `SCENARIO_MAX_BYTES` is the definition's cap, so an id inside a definition
  // that passed it always fits here.
  scenarioId: SCENARIO_STR_256K.nullable(),
  outcome: z.enum(["applied", "deferred", "rejected"]),
  // The rejection messages embed the path they are about
  // (`idTagPool.file "<path>" is not valid JSON`), so bounding this tighter
  // than `path` reintroduces exactly the same silent loss on the one outcome
  // an operator most needs to see.
  error: STR_64K.nullable(),
});

/** Server → client push. Distinguished by `kind`. */
export const eventEnvelopeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cp"),
    cpId: z.string().max(256),
    evt: cliEventWireSchema,
    /**
     * Per charge point, increasing by one per event the daemon publishes for
     * `cpId`, starting at 1. Sent only by a daemon started with `--event-seq`
     * (`server.info.eventSeq` says so); absent otherwise.
     */
    seq: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("registry"),
    change: z.enum(["added", "removed", "updated", "reset"]),
    cp: cpListItemSchema.optional(),
  }),
  z.object({
    kind: z.literal("config"),
    event: z.literal("config-changed"),
    config: wireSimulatorConfigSchema.nullable(),
  }),
  scenarioDefinitionsChangedEnvelopeSchema,
  fileReloadEnvelopeSchema,
  z.object({
    /** The stations whose summary changed since the last one, to the scope
     *  `"summaries"` only; several times a second at most. */
    kind: z.literal("summaries"),
    changed: PER_STATION(stationSummarySchema),
  }),
]);
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

/**
 * `snapshot: "scope"` asks for an ack with only what the scope is about: the
 * one station of a charge point's scope, for `"registry"` no `perCp`, for the
 * scopes about something else no stations. By default every station comes along
 * whatever the scope, which older clients rely on.
 *
 * `events` narrows the scope to the kinds named: what is sent is in the scope
 * and in the list. Without it everything the scope delivers is sent.
 */
export const subscribeParamsSchema = z.object({
  scope: STR_64K,
  snapshot: z.enum(["full", "scope"]).optional(),
  events: z
    .array(
      z.enum(EVENT_KINDS, {
        error: ({ input }) =>
          `events: unknown event kind ${JSON.stringify(input)?.slice(0, 100)}`,
      }),
    )
    .min(1, "events: name at least one event kind, or leave it out")
    .max(EVENT_KINDS.length)
    .optional(),
});

/** Atomic `events.subscribe` ack: rooms joined + the current snapshot. */
export const subscribeResultSchema = z.object({
  subscribed: ARRAY_1000(z.string().max(256)),
  snapshot: z.object({
    cps: PER_STATION(cpListItemSchema),
    perCp: z.record(z.string(), statusWireSchema),
    /** Every station's summary; only for the scope `"summaries"`. */
    summaries: PER_STATION(stationSummarySchema).optional(),
  }),
});
export type SubscribeResult = z.infer<typeof subscribeResultSchema>;
