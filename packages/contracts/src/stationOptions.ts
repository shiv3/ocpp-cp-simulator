import { z } from "zod";

/**
 * Station options: what the station does where the standard leaves it free
 * or where a real station deviates. One typed group, read when a decision is
 * made, so a write is in force at the next decision (no reboot needed).
 *
 * Layers, later wins: the default (the standard), `cp.create` / `cp.update`
 * (the older top-level fields `bootOnReconnect`, `meterValueDecimalSeparator`,
 * `emptyMeterValues`, `ocpp2StatusCadence` and
 * `chargerCapabilities.smartCharging.profilesLostOn` set the same options),
 * `cp.options.set`, a running scenario.
 */
export const stationOptionsSchema = z
  .object({
    boot: z
      .object({
        onReconnect: z
          .enum(["spec", "always", "never"])
          .optional()
          .describe(
            "When an automatic reconnect sends a BootNotification: spec (the standard: not while the boot data, identity and CSMS URL are unchanged and the last boot was Accepted), always, never",
          ),
      })
      .strict()
      .optional(),
    meter: z
      .object({
        decimalSeparator: z
          .enum([".", ","])
          .optional()
          .describe(
            'OCPP 1.6 only: the decimal separator of every SampledValue.value; "," is refused on other versions',
          ),
        emptyMeterValues: z
          .boolean()
          .optional()
          .describe(
            "Periodic and clock-aligned samples of a transaction go out with an empty sampledValue list (non-conformant, for negative tests)",
          ),
      })
      .strict()
      .optional(),
    status: z
      .object({
        ocpp2Cadence: z
          .enum(["everyChange", "newValueOnly"])
          .optional()
          .describe(
            "OCPP 2.x: report every status change, or only a value that differs from the last acknowledged one",
          ),
      })
      .strict()
      .optional(),
    smartCharging: z
      .object({
        profilesLostOn: z
          .array(
            z.enum([
              "boot",
              "connectionLoss",
              "transactionEnd",
              "transactionEnd:all",
            ]),
          )
          .max(4)
          .optional()
          .describe(
            "When the station silently forgets its charging profiles (see chargerCapabilities.smartCharging.profilesLostOn); an empty list: never",
          ),
      })
      .strict()
      .optional(),
    reservations: z
      .object({
        lostOn: z
          .array(z.enum(["boot"]))
          .max(1)
          .optional()
          .describe(
            "OCPP 2.x: when the station forgets its reservations. boot: a Reset or reboot drops them (the specification keeps them: Reserved is persistent across reboots, B01.FR.13, B11.FR.05); an empty list: never. OCPP 1.6 has no rule and drops them on a hard reset either way",
          ),
      })
      .strict()
      .optional(),
  })
  .strict();

export type StationOptions = z.infer<typeof stationOptionsSchema>;

/** Every option by its dotted path, as `cp.options.set` `remove` names it. */
export const STATION_OPTION_PATHS = [
  "boot.onReconnect",
  "meter.decimalSeparator",
  "meter.emptyMeterValues",
  "status.ocpp2Cadence",
  "smartCharging.profilesLostOn",
  "reservations.lostOn",
] as const;
export type StationOptionPath = (typeof STATION_OPTION_PATHS)[number];

/**
 * Where an option's value in force comes from: a layer, or `configuration`
 * for `boot.onReconnect` when the 2.x key `BootOnReconnect` (a CSMS or
 * `cp.config_keys.set` write) was written after the layers and decides.
 */
export const STATION_OPTION_SOURCES = [
  "default",
  "create",
  "runtime",
  "scenario",
  "configuration",
] as const;
export type StationOptionSource = (typeof STATION_OPTION_SOURCES)[number];

/** What `cp.options.get` and `cp.options.set` answer. */
export const stationOptionsViewSchema = z.object({
  /** The value in force of every option. */
  options: z.object({
    boot: z.object({ onReconnect: z.enum(["spec", "always", "never"]) }),
    meter: z.object({
      decimalSeparator: z.enum([".", ","]),
      emptyMeterValues: z.boolean(),
    }),
    status: z.object({ ocpp2Cadence: z.enum(["everyChange", "newValueOnly"]) }),
    smartCharging: z.object({
      profilesLostOn: z.array(
        z.enum([
          "boot",
          "connectionLoss",
          "transactionEnd",
          "transactionEnd:all",
        ]),
      ),
    }),
    reservations: z.object({ lostOn: z.array(z.enum(["boot"])) }),
  }),
  /** Which layer the value in force of each option comes from. */
  sources: z.record(z.string(), z.enum(STATION_OPTION_SOURCES)),
});

/**
 * One option written as text (the `stationOption` scenario node): `path` and
 * the value as the editor and the file give it. Booleans are `true`/`false`,
 * a list is comma separated (empty: no entries). Throws a `Error` that names
 * the option and what it accepts.
 */
export function stationOptionFromText(
  path: StationOptionPath,
  text: string,
): StationOptions {
  const [group, name] = path.split(".") as [string, string];
  const trimmed = text.trim();
  let value: unknown = trimmed;
  if (path === "meter.emptyMeterValues") {
    if (trimmed !== "true" && trimmed !== "false") {
      throw new Error(`${path}: expected true or false, got "${text}"`);
    }
    value = trimmed === "true";
  } else if (
    path === "smartCharging.profilesLostOn" ||
    path === "reservations.lostOn"
  ) {
    value = trimmed === "" ? [] : trimmed.split(",").map((v) => v.trim());
  }
  const parsed = stationOptionsSchema.safeParse({ [group]: { [name]: value } });
  if (!parsed.success) {
    throw new Error(
      `${path}: ${parsed.error.issues[0]?.message ?? "invalid value"} (got "${text}")`,
    );
  }
  return parsed.data;
}
