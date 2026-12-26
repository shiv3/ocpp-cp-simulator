/** `trace to-scenario`: records in, scenario file and the list of what it cannot say out. */
import { buildScenario, type ScenarioFile } from "./build";
import { extractSteps } from "./extract";
import type { BootIdentity, InvariantRecord, ToScenarioOptions } from "./types";

export type { ToScenarioOptions } from "./types";
export type { ScenarioFile } from "./build";

export interface ConversionReport {
  readonly chargePointId: string;
  readonly ocppVersion: string;
  readonly connectorId: number;
  readonly steps: number;
  readonly identity: BootIdentity;
  /** One sentence each: what the scenario cannot say. */
  readonly notExpressed: readonly string[];
}

export type ConversionResult =
  | {
      readonly ok: true;
      readonly scenario: ScenarioFile;
      readonly report: ConversionReport;
    }
  | { readonly ok: false; readonly message: string };

export function convertTraceToScenario(
  records: readonly InvariantRecord[],
  options: ToScenarioOptions = {},
): ConversionResult {
  const extracted = extractSteps(records, options);
  if (!extracted.ok) return extracted;
  const x = extracted.extraction;
  return {
    ok: true,
    scenario: buildScenario(x, options),
    report: {
      chargePointId: x.chargePointId,
      ocppVersion: x.ocppVersion,
      connectorId: x.connectorId,
      steps: x.steps.length,
      identity: x.identity,
      notExpressed: x.notExpressed,
    },
  };
}
