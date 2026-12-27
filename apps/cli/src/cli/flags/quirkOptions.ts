import type { CLIOptions } from "../../types";
import type { ParseState } from "./parseState";

/** The options for how a station deviates on the wire; one not given stays absent. */
export function quirkOptions(
  s: ParseState,
): Pick<
  CLIOptions,
  "meterValueDecimalSeparator" | "emptyMeterValues" | "bootOnReconnect"
> {
  return {
    ...(s.meterValueDecimalSeparator
      ? { meterValueDecimalSeparator: s.meterValueDecimalSeparator }
      : {}),
    ...(s.emptyMeterValues ? { emptyMeterValues: true } : {}),
    ...(s.bootOnReconnect ? { bootOnReconnect: s.bootOnReconnect } : {}),
  };
}
