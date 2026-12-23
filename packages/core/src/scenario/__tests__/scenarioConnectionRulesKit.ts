import { validateScenarioGraph } from "../scenarioGraphValidator";

export const node = (
  id: string,
  type = "delay",
  data?: Record<string, unknown>,
) => ({
  id,
  type,
  ...(data ? { data } : {}),
});
export const edge = (
  source: string,
  target: string,
  sourceHandle?: string,
) => ({
  id: `${source}>${target}${sourceHandle ? `:${sourceHandle}` : ""}`,
  source,
  target,
  ...(sourceHandle ? { sourceHandle } : {}),
});
export const codes = (def: Parameters<typeof validateScenarioGraph>[0]) =>
  validateScenarioGraph(def).map((i) => i.code);
/** The issues of `START → n` (n a node with id "n"). */
export const issuesAfterStart = (n: ReturnType<typeof node>) =>
  validateScenarioGraph({
    nodes: [node("s", "start"), n],
    edges: [edge("s", "n")],
  });
