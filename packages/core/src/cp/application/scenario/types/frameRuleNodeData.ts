import type { WireFault } from "../../../domain/charge-point/wireFaults";
import type { BaseNodeData } from "./nodeData";

/**
 * Frame Rule Node Data (1.18) — puts wire rules on the station's own frames
 * for this run (the entries of `chargerCapabilities.faults`: rewrite, lose,
 * suppress, delay, hold, reorder, ...). `arm` (default) adds `rules` after the
 * rules already in force; `release` lets the frames held by the rule `ruleId`
 * (every held frame without it) go out; `disarm` takes this run's rules out
 * before the run ends. A rule the station refuses fails the run. Armed rules
 * are removed when the run ends, its held frames going out.
 */
export type FrameRuleNodeData = BaseNodeData & {
  action?: "arm" | "release" | "disarm";
  rules?: WireFault[];
  ruleId?: string;
};
