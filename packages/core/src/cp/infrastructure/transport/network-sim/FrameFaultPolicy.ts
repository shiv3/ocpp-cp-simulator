import type { ResolvedNetworkSimConfig } from "./config";
import type { FrameContext } from "./FrameContext";

export interface FrameFaultDecision {
  /** Id of the first drop rule that fired; the frame is lost on the wire. */
  droppedBy: string | undefined;
  /** Ids of the duplicate rules that fired, each adding one extra copy. */
  duplicatedBy: string[];
}

/** Extra copies one frame can produce, so a rule set cannot flood the link. */
export const MAX_EXTRA_COPIES = 4;

/**
 * Decide the fate of one frame under the `drop` and `duplicate` rules (#239).
 *
 * Every matching rule draws exactly once from its own seeded stream, in rule
 * order, whatever the other rules decided: the same seed and the same frame
 * sequence give the same decisions, and one rule's outcome never shifts
 * another rule's stream. A rule fires when its draw is below `probability`
 * (0 never, 1 always). A dropped frame is not duplicated.
 */
export function evaluateFrameFaults(
  ctx: FrameContext,
  rules: ResolvedNetworkSimConfig["rules"],
  rngFor: (ruleId: string) => () => number,
): FrameFaultDecision {
  let droppedBy: string | undefined;
  const duplicatedBy: string[] = [];

  for (const ruleId of Object.keys(rules)) {
    const rule = rules[ruleId];
    if (rule.type !== "drop" && rule.type !== "duplicate") {
      continue;
    }

    const direction = rule.direction ?? "both";
    if (direction !== "both" && direction !== ctx.direction) {
      continue;
    }
    if (
      rule.match !== undefined &&
      (ctx.action === undefined || !rule.match.actions.includes(ctx.action))
    ) {
      continue;
    }

    const fired = (rngFor(ruleId)() >>> 0) / 4_294_967_296 < rule.probability;
    if (!fired) {
      continue;
    }
    if (rule.type === "drop") {
      droppedBy ??= ruleId;
    } else if (duplicatedBy.length < MAX_EXTRA_COPIES) {
      duplicatedBy.push(ruleId);
    }
  }

  if (droppedBy !== undefined) {
    duplicatedBy.length = 0;
  }
  return { droppedBy, duplicatedBy };
}
