import { SCHEMA_SETS } from "../../shared/ocppSchemaSets";
import { OCPP_2_1 } from "../types/OcppVersion";

type MeterValuesSchema = {
  definitions?: { MeasurandEnumType?: { enum?: string[] } };
};

function enumOf(schema: unknown): ReadonlySet<string> {
  return new Set(
    // Absent where a bundle leaves out the 2.x sets (the k6 engine).
    (schema as MeterValuesSchema | undefined)?.definitions?.MeasurandEnumType
      ?.enum ?? [],
  );
}

const MEASURANDS_V201 = enumOf(SCHEMA_SETS.V201.request.MeterValues);
const MEASURANDS_V21 = enumOf(SCHEMA_SETS.V21.request.MeterValues);

type MeterValuesV16Schema = {
  properties?: {
    meterValue?: {
      items?: {
        properties?: {
          sampledValue?: {
            items?: { properties?: { measurand?: { enum?: string[] } } };
          };
        };
      };
    };
  };
};

/** The 1.6 `Measurand` values (§7.31), from the vendored MeterValues schema. */
export const MEASURANDS_V16: ReadonlySet<string> = new Set(
  (SCHEMA_SETS.V16.request.MeterValues as MeterValuesV16Schema).properties
    ?.meterValue?.items?.properties?.sampledValue?.items?.properties?.measurand
    ?.enum ?? [],
);

/**
 * The values of `MeasurandEnumType` of a 2.x station's version (Part 3 JSON
 * schemas). It has no `Temperature` or `RPM`: those are 1.6 measurands (#714).
 */
export function measurandEnumFor(ocppVersion: string): ReadonlySet<string> {
  return ocppVersion === OCPP_2_1 ? MEASURANDS_V21 : MEASURANDS_V201;
}

/** The members of `measurands` outside the station's `MeasurandEnumType`. */
export function unknownMeasurands(
  measurands: readonly string[],
  ocppVersion: string,
): string[] {
  const allowed = measurandEnumFor(ocppVersion);
  return measurands.filter((m) => !allowed.has(m));
}
