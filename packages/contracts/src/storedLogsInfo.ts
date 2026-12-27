import { z } from "zod";

/** `logs.info`: the lines `logs.get` returns, and what is missing before them. */
export const storedLogsInfoSchema = z
  .object({
    kept: z.number().int().min(0).describe("Lines `logs.get` returns now"),
    dropped: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        "Older lines a limit has removed since the start or the last `logs.clear`; null when they are not counted (rows in --state-db)",
      ),
    cleared: z
      .boolean()
      .describe("`logs.clear` removed lines since the daemon started"),
    oldestTimestamp: z
      .string()
      .nullable()
      .describe(
        "Time of the first line kept, which on a simulated clock need not be the earliest time; null without lines",
      ),
  })
  .strict();

export type StoredLogsInfo = z.infer<typeof storedLogsInfoSchema>;
