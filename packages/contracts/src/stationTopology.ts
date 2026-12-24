import { z } from "zod";

/**
 * How the connectors of a charge point group into EVSEs (#628):
 * `evses[e - 1].connectors[c - 1]` is OCPP 2.x connector `c` of EVSE `e`. The
 * flat connector ids (OCPP 1.6 `connectorId`, the control plane's `connector`)
 * run across the list, EVSE by EVSE.
 */
export const stationTopologySchema = z
  .object({
    evses: z
      .array(
        z
          .object({
            connectors: z
              .array(
                z
                  .object({
                    connectorType: z
                      .string()
                      .regex(/^[A-Za-z0-9-]{1,20}$/)
                      .optional()
                      .describe(
                        "OCPP 2.x connector type, e.g. cCCS2, cG105, sType2",
                      ),
                  })
                  .strict(),
              )
              .min(1)
              .max(8),
          })
          .strict(),
      )
      .min(1)
      .max(1_000),
  })
  .strict();

/** The same shape read-only, for code that only carries it. */
export interface ReadonlyStationTopology {
  readonly evses: ReadonlyArray<{
    readonly connectors: ReadonlyArray<{ readonly connectorType?: string }>;
  }>;
}
