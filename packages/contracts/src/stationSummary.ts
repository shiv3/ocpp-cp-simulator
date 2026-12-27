import { z } from "zod";

import { STR_64K } from "./limits";

/** A scenario run in flight on a connector. */
const activeRunSummarySchema = z.object({
  state: z.enum(["running", "paused", "stepping", "waiting"]),
  name: STR_64K,
  /** What a waiting run is parked on: an action, a status, else its type. */
  waitingFor: STR_64K.optional(),
});

const connectorSummarySchema = z.object({
  id: z.number().int(),
  status: STR_64K,
  meterValue: z.number(),
  soc: z.number().nullable(),
  transactionId: z.number().nullable(),
  run: activeRunSummarySchema.optional(),
});

/**
 * What a list of stations shows of one: its live state without configuration,
 * settings and history (`cp.status` has those). The scope `"summaries"` sends
 * one per station whose summary changed, however many events that took, so a
 * console can follow thousands of stations without an event per change.
 */
export const stationSummarySchema = z.object({
  cpId: STR_64K,
  status: STR_64K,
  /** Whether the connection to the CSMS is up; `status` follows only when the
   *  CSMS accepted the station. */
  connected: z.boolean(),
  error: STR_64K,
  heartbeat: z.object({
    intervalSeconds: z.number(),
    lastSentAt: z.string().nullable(),
  }),
  connectors: z.array(connectorSummarySchema).max(1_000),
});
export type StationSummary = z.infer<typeof stationSummarySchema>;
