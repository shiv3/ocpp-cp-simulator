import { toJunit } from "@ocpp-cp-simulator/suite/junit";
import { suiteOfSingleRun } from "@ocpp-cp-simulator/suite/singleRun";
import type { ScenarioRunResult } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioAssertions";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import { requirePositiveInt, requireString } from "../jsonModeParams";
import type { SingleCpCommandOps } from "../singleCpTarget";
import { toRunResult } from "./runResult";
import { stationRedactor } from "./secrets";

/**
 * One scenario run report as JUnit XML (`scenario_report` with `format:
 * "junit"`, #1165): a suite of one test case, written by the same renderer
 * as `suite run --junit`.
 */
export function scenarioReportToJunit(report: ScenarioRunResult): string {
  return toJunit(
    suiteOfSingleRun({
      version: report.ocppVersion,
      templateId: report.templateId ?? report.scenarioId,
      run: toRunResult(report),
    }),
    stationRedactor(report.cpId),
  );
}

type ReportFormat = "json" | "junit";

/**
 * `scenario_report` with an optional `format` (#1165): the report object, or
 * the run as JUnit XML. Without `format` the object goes out unchanged (TCK
 * contract).
 */
export function renderScenarioReport(
  report: ScenarioRunResult | null,
  format: ReportFormat | undefined,
): ScenarioRunResult | string | null {
  return report && format === "junit" ? scenarioReportToJunit(report) : report;
}

/** The JSON-Lines `scenario_report` command. */
export async function jsonLinesScenarioReport(
  ops: Pick<SingleCpCommandOps, "getScenarioReport">,
  params: Record<string, unknown>,
): Promise<ScenarioRunResult | string | null> {
  const connectorId = requirePositiveInt(params, "connector");
  const scenarioId = requireString(params, "scenarioId");
  const runId =
    params.runId === undefined ? undefined : requireString(params, "runId");
  const format =
    params.format === undefined ? "json" : requireString(params, "format");
  if (format !== "json" && format !== "junit") {
    throw new Error("format must be one of: json, junit");
  }
  return renderScenarioReport(
    await ops.getScenarioReport(connectorId, scenarioId, runId),
    format,
  );
}

/** The daemon's `scenario_report` method (control plane, RPC). */
export async function facadeScenarioReport(
  service: Pick<ChargePointService, "getScenarioReport">,
  cpId: string,
  params: {
    connector: number;
    scenarioId: string;
    runId?: string;
    format?: ReportFormat;
  },
): Promise<ScenarioRunResult | string | null> {
  return renderScenarioReport(
    await service.getScenarioReport(
      cpId,
      params.connector,
      params.scenarioId,
      params.runId,
    ),
    params.format,
  );
}
