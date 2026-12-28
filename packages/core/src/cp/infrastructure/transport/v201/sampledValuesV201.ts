import type { MeterValuesRequest as MeterValuesRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import {
  unitOfMeasurandV2x,
  type ReadingContext,
  type SampledValue,
} from "../../../domain/connector/MeterValueBuilder";
import {
  signReading,
  toOcpp2SignedMeterValue,
  type OcmfReading,
  type SignedMeterSource,
} from "../../../domain/connector/SignedMeterData";

/** A 2.x SampledValueType, of MeterValues and TransactionEvent alike. */
export type V201MeterValuesSampledValue =
  MeterValuesRequestV201["meterValue"][number]["sampledValue"][number];

/** 1.6-shaped builder output → 2.0.1 SampledValueType. `context` is
 *  carried through since #335; it used to be computed and dropped. */
export function toV201SampledValues(
  sampledValues: SampledValue[],
): V201MeterValuesSampledValue[] {
  return sampledValues.map((sv) => {
    // #713: the unit of the measurand (Part 2 Appendices ch. 2) when the
    // builder left it out; "Wh" is the default a CSMS assumes without one.
    const unit =
      sv.unit ?? (sv.measurand ? unitOfMeasurandV2x(sv.measurand) : undefined);
    return {
      value: Number(sv.value),
      measurand: sv.measurand as V201MeterValuesSampledValue["measurand"],
      unitOfMeasure:
        unit || sv.multiplier !== undefined
          ? {
              ...(unit ? { unit } : {}),
              ...(sv.multiplier !== undefined
                ? { multiplier: sv.multiplier }
                : {}),
            }
          : undefined,
      ...(sv.context
        ? { context: sv.context as V201MeterValuesSampledValue["context"] }
        : {}),
      // 2.0.1/2.1 SampledValueType carries `phase` (§2.36 / §2.44) — pass the
      // builder's L1/L2/L3 tag through rather than letting a CSMS receive
      // four indistinguishable samples per measurand (#301).
      ...(sv.phase
        ? { phase: sv.phase as V201MeterValuesSampledValue["phase"] }
        : {}),
      // `location` was computed and dropped before the overrides of #616 (and
      // the main meter's Inlet, #617) could set it.
      ...(sv.location
        ? {
            location: sv.location as V201MeterValuesSampledValue["location"],
          }
        : {}),
    };
  });
}

/**
 * #315: while `SampledDataSignReadings` is on, sign `reading` and attach it
 * as `signedMeterValue` to the energy register sample (adding one, with
 * `context`, if the measurand list has none). Unchanged when signing is off.
 */
export function withSignedEnergy(
  chargePoint: SignedMeterSource,
  sampledValue: V201MeterValuesSampledValue[],
  connectorId: number,
  idTag: string,
  reading: OcmfReading,
  context?: ReadingContext,
): [V201MeterValuesSampledValue, ...V201MeterValuesSampledValue[]] {
  const list = sampledValue as [
    V201MeterValuesSampledValue,
    ...V201MeterValuesSampledValue[],
  ];
  // Clock-aligned samples are not signed (no aligned/fiscal records yet).
  if (context === "Sample.Clock") return list;
  const signed = signReading(chargePoint, connectorId, idTag, reading);
  if (!signed) return list;
  const withContext = context
    ? { context: context as V201MeterValuesSampledValue["context"] }
    : {};
  const signedMeterValue = toOcpp2SignedMeterValue(signed);
  const energy = list.findIndex(
    (sv) =>
      (sv.measurand ?? "Energy.Active.Import.Register") ===
        "Energy.Active.Import.Register" && !sv.phase,
  );
  if (energy >= 0) {
    return list.map((sv, i) =>
      i === energy ? { ...sv, ...withContext, signedMeterValue } : sv,
    ) as typeof list;
  }
  return [
    ...list,
    {
      value: reading.energyWh / 1000,
      measurand: "Energy.Active.Import.Register",
      unitOfMeasure: { unit: "kWh" },
      ...withContext,
      signedMeterValue,
    },
  ];
}
