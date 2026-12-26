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
      .enum(["real", "scaled"])
      .describe(
        "`real`: the platform clock (no --time-scale / --time-origin); `scaled`: the shared simulated clock",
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
  })
  .strict();
export type ClockInfo = z.infer<typeof clockInfoSchema>;

const instant = z
  .union([z.string().datetime({ offset: true }), z.number().int()])
  .describe("ISO 8601 date-time, or epoch milliseconds");

export const CLOCK_METHODS = {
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
