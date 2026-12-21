import { isFromReference } from "../cp/application/scenario/resolveFrom";

/**
 * What a scenario needs from outside the simulator (#1166): the hooks that
 * make the CSMS send the calls its `csmsCallTrigger` nodes wait for, and the
 * profile keys its `$from` references read. The suite decides SKIP from this
 * before the run starts, instead of failing half way through.
 */
export interface ScenarioNeeds {
  /** Distinct `hook` names of the {@link HOOKED_NODE_TYPES} nodes, sorted. */
  readonly hooks: readonly string[];
  /** Distinct paths read from the `$from` root `profile`, without the root
   *  (`$from: "profile.id_tokens.valid"` lists `id_tokens.valid`), sorted. */
  readonly profileKeys: readonly string[];
}

/** The nodes that wait for a call only the CSMS can cause and so take a `hook`. */
export const HOOKED_NODE_TYPES: ReadonlySet<string> = new Set([
  "csmsCallTrigger",
  "remoteStartTrigger",
  "remoteStopTrigger",
  "reservationTrigger",
]);

/** The parts of a scenario this reads; a full `ScenarioDefinition` fits. */
interface NeedsInput {
  readonly nodes?: ReadonlyArray<{ type?: unknown; data?: unknown }>;
  readonly edges?: ReadonlyArray<unknown>;
}

/**
 * Pure: reads the scenario, touches no run. Walks every node's data and every
 * edge (loop bounds read `$from` too), through nested objects and arrays, so a
 * reference in a `payload`, a `switch` case, a `setState` value, a behavior's
 * `params` or a loop's `until` counts. A `hook` or reference the run would
 * never reach (an unconnected node) still counts: the answer is what the file
 * needs, not what one run happens to use.
 */
export function scenarioNeeds(scenario: NeedsInput): ScenarioNeeds {
  const hooks = new Set<string>();
  const profileKeys = new Set<string>();

  const walk = (value: unknown): void => {
    if (isFromReference(value)) {
      const [root, ...rest] = value.$from.split(".");
      if (root === "profile" && rest.length > 0)
        profileKeys.add(rest.join("."));
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (typeof value === "object" && value !== null) {
      Object.values(value).forEach(walk);
    }
  };

  for (const node of scenario.nodes ?? []) {
    const data = node.data as { hook?: unknown } | undefined;
    if (
      HOOKED_NODE_TYPES.has(node.type as string) &&
      typeof data?.hook === "string" &&
      data.hook !== ""
    ) {
      hooks.add(data.hook);
    }
    walk(node.data);
  }
  for (const edge of scenario.edges ?? []) walk(edge);

  return {
    hooks: [...hooks].sort(),
    profileKeys: [...profileKeys].sort(),
  };
}
