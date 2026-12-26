/** Builds the scenario file (schema 1.17) from the steps of an {@link Extraction}. */
import { SESSION_CONFIG_KEYS } from "./extract";
import type { Extraction, Step } from "./types";

/** `SCENARIO_SCHEMA_VERSION` of packages/core; a test keeps the two equal. */
export const TO_SCENARIO_SCHEMA_VERSION = "1.17";

export interface ScenarioNode {
  readonly id: string;
  readonly type: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly data: Record<string, unknown>;
}

export interface ScenarioFile {
  readonly schemaVersion: string;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly targetType: "connector";
  readonly targetId: number;
  readonly trigger: { readonly type: "manual" };
  readonly defaultExecutionMode: "oneshot";
  readonly enabled: boolean;
  readonly ocppVersions: readonly string[];
  readonly tags: readonly string[];
  readonly nodes: readonly ScenarioNode[];
  readonly edges: ReadonlyArray<{
    readonly id: string;
    readonly source: string;
    readonly target: string;
  }>;
}

export interface BuildOptions {
  /** Longest `delay`, in seconds. */
  readonly maxGapSeconds?: number;
}

/** The node of a step; `undefined` data keys are left out. */
function nodeOf(step: Step): { type: string; data: Record<string, unknown> } {
  switch (step.kind) {
    case "plugin":
      return {
        type: "connectorPlug",
        data: { label: "Plug in", action: "plugin" },
      };
    case "plugout":
      return {
        type: "connectorPlug",
        data: { label: "Plug out", action: "plugout" },
      };
    case "present":
      return {
        type: "presentToken",
        data: { label: `Present ${step.tagId}`, tagId: step.tagId },
      };
    case "register":
      return {
        type: "meterValue",
        data: {
          label: `Register ${step.wh} Wh`,
          value: step.wh,
          sendMessage: false,
        },
      };
    case "meter":
      return {
        type: "meterValue",
        data: {
          label: `MeterValues ${step.wh} Wh`,
          value: step.wh,
          sendMessage: true,
        },
      };
    case "start":
      return {
        type: "transaction",
        data: {
          label: "Start transaction",
          action: "start",
          ...(step.tagId !== "" ? { tagId: step.tagId } : {}),
        },
      };
    case "stop":
      return {
        type: "transaction",
        data: {
          label: "Stop transaction",
          action: "stop",
          ...(step.reason !== undefined ? { stopReason: step.reason } : {}),
        },
      };
  }
}

const safeId = (s: string): string => s.replace(/[^A-Za-z0-9_.-]+/g, "-");

export function buildScenario(
  x: Extraction,
  options: BuildOptions = {},
): ScenarioFile {
  const nodes: ScenarioNode[] = [];
  const edges: Array<{ id: string; source: string; target: string }> = [];
  let y = 50;
  const add = (type: string, data: Record<string, unknown>): void => {
    const id = `n${nodes.length + 1}`;
    nodes.push({ id, type, position: { x: 400, y }, data });
    y += 100;
    if (nodes.length > 1)
      edges.push({
        id: `e${edges.length + 1}`,
        source: nodes[nodes.length - 2].id,
        target: id,
      });
  };
  add("start", { label: "Start", triggerOn: "connect" });
  for (const c of x.config.filter(
    (k) =>
      !k.readonly && SESSION_CONFIG_KEYS.has(k.key) && k.value !== "[redacted]",
  ))
    add("configSet", {
      label: `Set ${c.key}`,
      key: c.key,
      value: c.value,
    });
  let last: number | undefined;
  let totalSeconds = 0;
  for (const step of x.steps) {
    if (step.atMs !== undefined) {
      if (last !== undefined) {
        const seconds = Math.min(
          Math.max(0, (step.atMs - last) / 1000),
          options.maxGapSeconds ?? Infinity,
        );
        const rounded = Math.round(seconds * 1000) / 1000;
        if (rounded > 0) {
          add("delay", { label: `Wait ${rounded} s`, delaySeconds: rounded });
          totalSeconds += rounded;
        }
      }
      last = step.atMs;
    }
    const n = nodeOf(step);
    add(n.type, n.data);
  }
  add("end", { label: "End" });

  const flags = [
    x.identity.vendor !== undefined &&
      `--vendor ${JSON.stringify(x.identity.vendor)}`,
    x.identity.model !== undefined &&
      `--model ${JSON.stringify(x.identity.model)}`,
  ].filter(Boolean);
  const description = [
    `Converted from a recorded session of ${x.chargePointId} (OCPP ${x.ocppVersion}), connector ${x.connectorId}: ${x.steps.length} steps over about ${Math.round(totalSeconds)} s.`,
    flags.length > 0
      ? `Run the station with ${flags.join(" ")} to match the recorded identity.`
      : "",
    "Not expressed:",
    ...x.notExpressed.map((n) => `- ${n}`),
  ]
    .filter((l) => l !== "")
    .join("\n");
  return {
    schemaVersion: TO_SCENARIO_SCHEMA_VERSION,
    id: `trace-${safeId(x.chargePointId)}-connector-${x.connectorId}`,
    name: `Recorded session: ${x.chargePointId}, connector ${x.connectorId}`,
    description,
    targetType: "connector",
    targetId: x.connectorId,
    trigger: { type: "manual" },
    defaultExecutionMode: "oneshot",
    enabled: true,
    ocppVersions: [x.ocppVersion],
    tags: ["from-trace"],
    nodes,
    edges,
  };
}
