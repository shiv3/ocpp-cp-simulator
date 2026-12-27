import type { FrameRuleNodeData } from "../types/nodeData";
import type { NodeRunContext } from "./context";

/**
 * Schema 1.18: arm, release or disarm wire rules for this run. The runtime
 * owns the rules it armed and takes them out when the run ends.
 */
export function executeFrameRule(
  ctx: NodeRunContext,
  data: FrameRuleNodeData,
): void {
  const action = data.action ?? "arm";
  if (!ctx.callbacks.onFrameRule) {
    throw new Error("frameRule: this station takes no wire rules");
  }
  if (action === "arm" && (!data.rules || data.rules.length === 0)) {
    throw new Error("frameRule: arm needs rules");
  }
  const n = ctx.callbacks.onFrameRule({ ...data, action });
  ctx.callbacks.log?.(
    action === "arm"
      ? `Frame rules armed: ${n}`
      : action === "release"
        ? `Frame rules released ${n} held frame(s)`
        : `Frame rules of this run taken out: ${n}`,
    "info",
  );
}
