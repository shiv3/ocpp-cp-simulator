import { z } from "zod";

/**
 * The simulated clock of a daemon run with `--time-scale` and/or
 * `--time-origin` (docs/concepts/simulated-time.md): one clock shared by every
 * charge point of the process, so two stations stamp the same instant with the
 * same time. A daemon on the platform clock reports `kind: "real"` and refuses
 * `clock.set`: its stations hold the platform clock already.
 */
export const clockInfoSchema = z
  .object({
    kind: z
      .enum(["real", "scaled", "stepped"])
      .describe(
        "`real`: the platform clock (no --time-scale / --time-origin); `scaled`: the shared simulated clock; `stepped`: a clock that moves only on `clock.advance` (--time-mode stepped)",
      ),
    scale: z
      .number()
      .describe("Simulated seconds per wall second; 1 on the platform clock"),
    now: z.string().describe("The clock's time now, ISO 8601 UTC"),
    wallNow: z.string().describe("The wall clock now, ISO 8601 UTC"),
    origin: z
      .string()
      .describe(
        "The instant the clock started at (--time-origin, else the wall time of the start), ISO 8601 UTC",
      ),
    nextDueAt: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Stepped clock only: when the earliest armed timer is due, ISO 8601 UTC, or null when none is armed",
      ),
    pendingTimers: z
      .number()
      .int()
      .optional()
      .describe("Stepped clock only: how many timers are armed"),
  })
  .strict();
export type ClockInfo = z.infer<typeof clockInfoSchema>;

const instant = z
  .union([z.string().datetime({ offset: true }), z.number().int()])
  .describe("ISO 8601 date-time, or epoch milliseconds");

const budgetMs = z
  .number()
  .int()
  .min(1)
  .max(600_000)
  .optional()
  .describe(
    "Wall-clock budget in ms for the whole call (default 10000). When it runs out the reply has settled=false and names what is outstanding",
  );

const ignoreUnanswered = z
  .array(z.string())
  .optional()
  .describe(
    "Stations whose answers are not waited for at all (a line that goes silent on purpose): time moves on whatever they have outstanding, so no wall-clock budget decides when. They are still listed in outstanding; settled is true when only they remain",
  );

const quietMs = z
  .number()
  .int()
  .min(0)
  .max(600_000)
  .optional()
  .describe(
    "Wall-clock ms to wait after the stations look quiet for a frame still on its way, e.g. a CALL the CSMS starts (default 0: one event-loop turn; capped by budgetMs)",
  );

export const steppedResultSchema = z
  .object({
    now: z.string().describe("The clock after the call, ISO 8601 UTC"),
    fired: z.number().int().describe("Timers that fired during the call"),
    sent: z.number().int().describe("Frames the stations wrote"),
    received: z.number().int().describe("Frames the stations read"),
    settled: z
      .boolean()
      .describe(
        "The target is reached and nothing this call waits for is outstanding: every CALL, both ways, of every station not given up is answered and no station is mid-handshake. A given-up station is listed in outstanding but does not make a call unsettled",
      ),
    nextDueAt: z
      .string()
      .nullable()
      .describe("The earliest timer still armed, ISO 8601 UTC, or null"),
    outstanding: z
      .array(
        z
          .object({
            cpId: z.string(),
            direction: z
              .enum(["outbound", "inbound", "connect"])
              .describe(
                "outbound: a CALL the station sent; inbound: a CALL it received and has not decided how to answer; connect: a handshake",
              ),
            messageId: z.string(),
            action: z.string(),
            since: z
              .string()
              .describe("Simulated time it began at, ISO 8601 UTC"),
            ignored: z
              .boolean()
              .describe(
                "The station is named in ignoreUnanswered: not waited for",
              ),
            gaveUp: z
              .boolean()
              .describe(
                "Later calls no longer wait for it, nor for the station's other work, until it is answered, times out or the station disconnects",
              ),
          })
          .strict(),
      )
      .optional()
      .describe(
        "What is still outstanding, given-up items marked; absent when nothing is",
      ),
  })
  .strict();
export type SteppedResult = z.infer<typeof steppedResultSchema>;

export const CLOCK_METHODS = {
  "clock.advance": {
    params: z
      .object({
        by: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Simulated milliseconds to move by; 0 runs what is due now and waits for quiet",
          ),
        to: instant
          .optional()
          .describe(
            "Move to this instant; before the clock's time is an error",
          ),
        budgetMs,
        quietMs,
        ignoreUnanswered,
      })
      .strict()
      .refine((p) => (p.by === undefined) !== (p.to === undefined), {
        message: "give exactly one of by and to",
      }),
    result: steppedResultSchema,
  },
  "clock.settle": {
    params: z.object({ budgetMs, quietMs, ignoreUnanswered }).strict(),
    result: steppedResultSchema,
  },
  "clock.get": { params: z.object({}).strict(), result: clockInfoSchema },
  "clock.set": {
    params: z
      .object({
        scale: z
          .number()
          .gt(0)
          .max(10_000)
          .optional()
          .describe("New pace; the time stays continuous across the change"),
        now: instant
          .optional()
          .describe(
            "Move the clock to this instant. Timers due by then fire at once, in due order",
          ),
      })
      .strict()
      .refine((p) => p.scale !== undefined || p.now !== undefined, {
        message: "give scale, now or both",
      }),
    result: clockInfoSchema,
  },
} satisfies Record<string, { params: z.ZodTypeAny; result: z.ZodTypeAny }>;
