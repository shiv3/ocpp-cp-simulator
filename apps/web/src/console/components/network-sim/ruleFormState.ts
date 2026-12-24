import { t } from "@/i18n";
import {
  type NetworkSimLayerConfig,
  type NetworkSimRule,
  type LatencyRule,
  type DropRule,
  type DuplicateRule,
  type ManualDisconnectRule,
  type PeriodicDisconnectRule,
  NETWORK_SIM_LIMITS,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/network-sim/config";

/**
 * Form-friendly representation of a single rule.
 * Actions are stored comma-separated for UI editing.
 */
export interface RuleFormEntry {
  id: string;
  type:
    | "latency"
    | "drop"
    | "duplicate"
    | "manual-disconnect"
    | "periodic-disconnect";
  direction?: "upstream" | "downstream" | "both";
  actions?: string; // comma-separated, trimmed
  delayMs?: number;
  jitterMs?: number;
  reconnectDelayMs?: number;
  intervalMs?: number;
  intervalJitterMs?: number;
  probability?: number; // 0..1, drop and duplicate rules
}

/**
 * Form state for a network simulation layer.
 * seed is stored as a string to allow user input validation.
 */
export interface LayerFormState {
  enabled: boolean;
  seed: string; // string for the input; parsed on convert to number
  rules: RuleFormEntry[];
}

/**
 * Classification of a per-CP rule entry in a layered form state.
 * - inherited: rule exists in global layer, not overridden in per-CP layer
 * - overridden: rule exists in both global and per-CP layers (non-null)
 * - disabled-inherited: rule exists in global, tombstoned (null) in per-CP
 * - local: rule exists in per-CP layer only
 */
export type RuleClassification =
  "inherited" | "overridden" | "disabled-inherited" | "local";

/**
 * Per-CP form entry extending RuleFormEntry with classification and tri-state enabled.
 * Tri-state enabled: undefined (inherit) / true (on) / false (off)
 */
export interface CpRuleFormEntry extends RuleFormEntry {
  classification: RuleClassification;
}

/**
 * Per-CP form state with tri-state enabled and classified rules.
 * enabled: undefined (inherit from global) / true (on) / false (off)
 */
export interface CpLayerFormState {
  enabled: boolean | undefined;
  seed: string;
  rules: CpRuleFormEntry[];
}

export const emptyLayerForm: LayerFormState = {
  enabled: false,
  seed: "1",
  rules: [],
};

/**
 * Convert a domain NetworkSimLayerConfig to form state for editing.
 * null config → emptyLayerForm.
 * actions array joined by ", ".
 */
export function layerConfigToForm(
  config: NetworkSimLayerConfig | null,
): LayerFormState {
  if (!config) {
    return { ...emptyLayerForm };
  }

  const rules: RuleFormEntry[] = [];

  for (const [id, rule] of Object.entries(config.rules)) {
    if (rule === null) {
      continue;
    }

    const entry: RuleFormEntry = { id, type: rule.type };

    if (rule.type === "latency") {
      const latency = rule as LatencyRule;
      if (latency.direction) entry.direction = latency.direction;
      if (latency.match?.actions) {
        entry.actions = latency.match.actions.join(", ");
      }
      entry.delayMs = latency.delayMs;
      if (latency.jitterMs !== undefined) {
        entry.jitterMs = latency.jitterMs;
      }
    } else if (rule.type === "drop" || rule.type === "duplicate") {
      const fault = rule as DropRule | DuplicateRule;
      if (fault.direction) entry.direction = fault.direction;
      if (fault.match?.actions) {
        entry.actions = fault.match.actions.join(", ");
      }
      entry.probability = fault.probability;
    } else if (rule.type === "manual-disconnect") {
      const manual = rule as ManualDisconnectRule;
      entry.reconnectDelayMs = manual.reconnectDelayMs;
    } else if (rule.type === "periodic-disconnect") {
      const periodic = rule as PeriodicDisconnectRule;
      entry.intervalMs = periodic.intervalMs;
      if (periodic.intervalJitterMs !== undefined) {
        entry.intervalJitterMs = periodic.intervalJitterMs;
      }
      entry.reconnectDelayMs = periodic.reconnectDelayMs;
    }

    rules.push(entry);
  }

  return {
    enabled: config.enabled ?? false,
    seed: String(config.seed ?? 1),
    rules,
  };
}

/**
 * Convert form state to domain config with validation.
 * Reject-only: never partial. Returns keyed field errors on failure.
 */
/**
 * Build the domain rule for one form row, omitting every optional field the
 * user left blank. The key must be absent, not present-and-undefined:
 * `validateLayerConfig` rejects an explicit `undefined` so that a required
 * field lost in a JSON round-trip is caught rather than silently dropped.
 */
function buildRule(
  rule: RuleFormEntry | CpRuleFormEntry,
): NetworkSimRule | null {
  if (rule.type === "latency") {
    const actionList = rule.actions
      ? rule.actions
          .split(",")
          .map((a) => a.trim())
          .filter((a) => a.length > 0)
      : [];

    const latency: LatencyRule = { type: "latency", delayMs: rule.delayMs! };
    if (rule.direction !== undefined) latency.direction = rule.direction;
    if (actionList.length > 0) latency.match = { actions: actionList };
    if (rule.jitterMs !== undefined) latency.jitterMs = rule.jitterMs;
    return latency;
  }

  if (rule.type === "drop" || rule.type === "duplicate") {
    const actionList = rule.actions
      ? rule.actions
          .split(",")
          .map((a) => a.trim())
          .filter((a) => a.length > 0)
      : [];
    const fault: DropRule | DuplicateRule = {
      type: rule.type,
      probability: rule.probability!,
    };
    if (rule.direction !== undefined) fault.direction = rule.direction;
    if (actionList.length > 0) fault.match = { actions: actionList };
    return fault;
  }

  if (rule.type === "manual-disconnect") {
    const manual: ManualDisconnectRule = {
      type: "manual-disconnect",
      reconnectDelayMs: rule.reconnectDelayMs!,
    };
    return manual;
  }

  if (rule.type === "periodic-disconnect") {
    const periodic: PeriodicDisconnectRule = {
      type: "periodic-disconnect",
      intervalMs: rule.intervalMs!,
      reconnectDelayMs: rule.reconnectDelayMs!,
    };
    if (rule.intervalJitterMs !== undefined) {
      periodic.intervalJitterMs = rule.intervalJitterMs;
    }
    return periodic;
  }

  return null;
}

export function formToLayerConfig(
  form: LayerFormState,
):
  | { ok: true; config: NetworkSimLayerConfig }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};

  // Parse seed
  let seed: number | undefined;
  if (form.seed === "") {
    errors["seed"] = t("consoleShared.networkSim.err.seedRequired");
  } else {
    const parsed = Number(form.seed);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 4_294_967_295) {
      errors["seed"] = t("consoleShared.networkSim.err.seedInvalid");
    } else {
      seed = parsed;
    }
  }

  // Check for duplicate rule IDs
  const seenIds = new Set<string>();
  for (let i = 0; i < form.rules.length; i += 1) {
    const rule = form.rules[i];
    if (!rule.id.trim()) {
      errors[`rules.${i}.id`] = t("consoleShared.networkSim.err.ruleIdEmpty");
    } else if (rule.id.length > NETWORK_SIM_LIMITS.maxIdLength) {
      errors[`rules.${i}.id`] = t(
        "consoleShared.networkSim.err.ruleIdTooLong",
        { max: NETWORK_SIM_LIMITS.maxIdLength },
      );
    } else if (seenIds.has(rule.id)) {
      errors[`rules.${i}.id`] = t(
        "consoleShared.networkSim.err.ruleIdDuplicate",
        { id: rule.id },
      );
    } else {
      seenIds.add(rule.id);
    }
  }

  // Check rule count
  if (form.rules.length > NETWORK_SIM_LIMITS.maxRulesPerLayer) {
    errors["rules"] = t("consoleShared.networkSim.err.tooManyRules", {
      max: NETWORK_SIM_LIMITS.maxRulesPerLayer,
    });
  }

  // Validate per-rule fields
  for (let i = 0; i < form.rules.length; i += 1) {
    const rule = form.rules[i];
    const prefix = `rules.${i}`;

    if (rule.type === "latency") {
      if (!rule.delayMs && rule.delayMs !== 0) {
        errors[`${prefix}.delayMs`] = t(
          "consoleShared.networkSim.err.delayRequired",
        );
      } else if (
        !Number.isInteger(rule.delayMs) ||
        rule.delayMs < 0 ||
        rule.delayMs > NETWORK_SIM_LIMITS.maxDelayMs
      ) {
        errors[`${prefix}.delayMs`] = t(
          "consoleShared.networkSim.err.delayRange",
          { max: NETWORK_SIM_LIMITS.maxDelayMs },
        );
      }

      if (rule.jitterMs !== undefined) {
        if (
          !Number.isInteger(rule.jitterMs) ||
          rule.jitterMs < 0 ||
          rule.jitterMs > NETWORK_SIM_LIMITS.maxDelayMs
        ) {
          errors[`${prefix}.jitterMs`] = t(
            "consoleShared.networkSim.err.jitterRange",
            { max: NETWORK_SIM_LIMITS.maxDelayMs },
          );
        }
      }

      if (rule.actions !== undefined) {
        const actionList = rule.actions
          .split(",")
          .map((a) => a.trim())
          .filter((a) => a.length > 0);

        if (actionList.length > 0) {
          if (actionList.length > NETWORK_SIM_LIMITS.maxActions) {
            errors[`${prefix}.actions`] = t(
              "consoleShared.networkSim.err.tooManyActions",
              { max: NETWORK_SIM_LIMITS.maxActions },
            );
          }

          for (let j = 0; j < actionList.length; j += 1) {
            const action = actionList[j];
            if (action.length > NETWORK_SIM_LIMITS.maxActionLength) {
              errors[`${prefix}.actions`] = t(
                "consoleShared.networkSim.err.actionTooLong",
                { max: NETWORK_SIM_LIMITS.maxActionLength },
              );
              break;
            }
          }
        }
      }
    } else if (rule.type === "drop" || rule.type === "duplicate") {
      if (
        rule.probability === undefined ||
        !Number.isFinite(rule.probability) ||
        rule.probability < 0 ||
        rule.probability > 1
      ) {
        errors[`${prefix}.probability`] = t(
          "consoleShared.networkSim.err.probabilityRange",
        );
      }
    } else if (rule.type === "manual-disconnect") {
      if (!rule.reconnectDelayMs && rule.reconnectDelayMs !== 0) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRequired",
        );
      } else if (
        !Number.isInteger(rule.reconnectDelayMs) ||
        rule.reconnectDelayMs < 0 ||
        rule.reconnectDelayMs > NETWORK_SIM_LIMITS.maxDelayMs
      ) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRange",
          { max: NETWORK_SIM_LIMITS.maxDelayMs },
        );
      }
    } else if (rule.type === "periodic-disconnect") {
      if (!rule.intervalMs && rule.intervalMs !== 0) {
        errors[`${prefix}.intervalMs`] = t(
          "consoleShared.networkSim.err.intervalRequired",
        );
      } else if (
        !Number.isInteger(rule.intervalMs) ||
        rule.intervalMs < 1 ||
        rule.intervalMs > 2_147_483_647
      ) {
        errors[`${prefix}.intervalMs`] = t(
          "consoleShared.networkSim.err.intervalRange",
        );
      }

      if (rule.intervalJitterMs !== undefined) {
        if (
          !Number.isInteger(rule.intervalJitterMs) ||
          rule.intervalJitterMs < 0 ||
          rule.intervalJitterMs > 2_147_483_647
        ) {
          errors[`${prefix}.intervalJitterMs`] = t(
            "consoleShared.networkSim.err.intervalJitterRange",
          );
        }
      }

      if (!rule.reconnectDelayMs && rule.reconnectDelayMs !== 0) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRequired",
        );
      } else if (
        !Number.isInteger(rule.reconnectDelayMs) ||
        rule.reconnectDelayMs < 0 ||
        rule.reconnectDelayMs > NETWORK_SIM_LIMITS.maxDelayMs
      ) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRange",
          { max: NETWORK_SIM_LIMITS.maxDelayMs },
        );
      }
    }
  }

  // If there are field-level errors, return them (reject-only)
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  // Build domain config
  const rules: Record<string, NetworkSimRule | null> = {};

  for (const rule of form.rules) {
    const built = buildRule(rule);
    if (built) rules[rule.id] = built;
  }

  const config: NetworkSimLayerConfig = {
    enabled: form.enabled,
    seed,
    rules,
  };

  return { ok: true, config };
}

/**
 * Convert a per-CP layer config to per-CP form state with classifications.
 * Classifies each rule in (inheritedRuleIds ∪ perCpRuleIds) by its presence
 * in inherited vs per-CP layer.
 *
 * Tri-state enabled: undefined (inherit) / true (on) / false (off)
 *
 * @param perCpLayer - The per-CP layer (can be null = fully inherited)
 * @param inheritedRules - Rules from global layer keyed by id
 * @returns Form state with classified rules
 */
export function cpLayerToForm(
  perCpLayer: NetworkSimLayerConfig | null,
  inheritedRules: Record<string, NetworkSimRule>,
): CpLayerFormState {
  const inheritedIds = new Set(Object.keys(inheritedRules));
  const perCpIds = new Set(Object.keys(perCpLayer?.rules ?? {}));
  const allIds = new Set([...inheritedIds, ...perCpIds]);

  const rules: CpRuleFormEntry[] = [];

  for (const id of Array.from(allIds).sort()) {
    const inheritedRule = inheritedRules[id];
    const perCpRuleOrTombstone = perCpLayer?.rules[id];

    // A tombstone naming a rule the global layer no longer has is a harmless
    // no-op (spec §3): there is nothing to display or disable, so drop it —
    // the next save self-heals the stored layer.
    if (perCpRuleOrTombstone === null && inheritedRule === undefined) {
      continue;
    }

    let classification: RuleClassification;
    let rule: NetworkSimRule | null;

    if (perCpRuleOrTombstone === undefined) {
      // Only in inherited
      classification = "inherited";
      rule = inheritedRule;
    } else if (perCpRuleOrTombstone === null) {
      // Tombstone in per-CP (disabled inherited)
      classification = "disabled-inherited";
      rule = inheritedRule;
    } else if (inheritedRule) {
      // In both (overridden)
      classification = "overridden";
      rule = perCpRuleOrTombstone;
    } else {
      // Only in per-CP (local)
      classification = "local";
      rule = perCpRuleOrTombstone;
    }

    // Convert rule to form entry
    const entry: RuleFormEntry = { id, type: rule.type };

    if (rule.type === "latency") {
      const latency = rule as LatencyRule;
      if (latency.direction) entry.direction = latency.direction;
      if (latency.match?.actions) {
        entry.actions = latency.match.actions.join(", ");
      }
      entry.delayMs = latency.delayMs;
      if (latency.jitterMs !== undefined) {
        entry.jitterMs = latency.jitterMs;
      }
    } else if (rule.type === "drop" || rule.type === "duplicate") {
      const fault = rule as DropRule | DuplicateRule;
      if (fault.direction) entry.direction = fault.direction;
      if (fault.match?.actions) {
        entry.actions = fault.match.actions.join(", ");
      }
      entry.probability = fault.probability;
    } else if (rule.type === "manual-disconnect") {
      const manual = rule as ManualDisconnectRule;
      entry.reconnectDelayMs = manual.reconnectDelayMs;
    } else if (rule.type === "periodic-disconnect") {
      const periodic = rule as PeriodicDisconnectRule;
      entry.intervalMs = periodic.intervalMs;
      if (periodic.intervalJitterMs !== undefined) {
        entry.intervalJitterMs = periodic.intervalJitterMs;
      }
      entry.reconnectDelayMs = periodic.reconnectDelayMs;
    }

    rules.push({ ...entry, classification });
  }

  return {
    enabled: perCpLayer?.enabled,
    seed: String(perCpLayer?.seed ?? 1),
    rules,
  };
}

/**
 * Convert per-CP form state to domain config with validation.
 * Only validates EDITABLE entries (overridden and local).
 * Inherited and disabled-inherited rows are read-only and not validated.
 * Reject-only: returns keyed field errors on failure.
 *
 * On success, produces a Record containing:
 * - Overridden entries as updated rules
 * - Disabled entries as null tombstones
 * - Local entries as new rules
 * - Inherited entries are omitted (layer inheritance)
 *
 * @param form - The per-CP form state
 * @returns { ok: true; config } or { ok: false; errors }
 */
export function formToCpLayer(
  form: CpLayerFormState,
):
  | { ok: true; config: NetworkSimLayerConfig | null }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};

  // Map rules with their original indices, then filter to only editable entries
  const editableRulesWithIndex = form.rules
    .map((rule, index) => ({ rule, index }))
    .filter(
      ({ rule }) =>
        rule.classification === "overridden" || rule.classification === "local",
    );

  // Check for duplicate rule IDs among editable rules
  const seenIds = new Set<string>();
  for (const { rule, index } of editableRulesWithIndex) {
    if (!rule.id.trim()) {
      errors[`rules.${index}.id`] = t(
        "consoleShared.networkSim.err.ruleIdEmpty",
      );
    } else if (rule.id.length > NETWORK_SIM_LIMITS.maxIdLength) {
      errors[`rules.${index}.id`] = t(
        "consoleShared.networkSim.err.ruleIdTooLong",
        { max: NETWORK_SIM_LIMITS.maxIdLength },
      );
    } else if (seenIds.has(rule.id)) {
      errors[`rules.${index}.id`] = t(
        "consoleShared.networkSim.err.ruleIdDuplicate",
        { id: rule.id },
      );
    } else {
      seenIds.add(rule.id);
    }
  }

  // Check rule count (editable only)
  if (editableRulesWithIndex.length > NETWORK_SIM_LIMITS.maxRulesPerLayer) {
    errors["rules"] = t("consoleShared.networkSim.err.tooManyRules", {
      max: NETWORK_SIM_LIMITS.maxRulesPerLayer,
    });
  }

  // Validate per-rule fields (only for editable rules)
  for (const { rule, index } of editableRulesWithIndex) {
    const prefix = `rules.${index}`;

    if (rule.type === "latency") {
      if (!rule.delayMs && rule.delayMs !== 0) {
        errors[`${prefix}.delayMs`] = t(
          "consoleShared.networkSim.err.delayRequired",
        );
      } else if (
        !Number.isInteger(rule.delayMs) ||
        rule.delayMs < 0 ||
        rule.delayMs > NETWORK_SIM_LIMITS.maxDelayMs
      ) {
        errors[`${prefix}.delayMs`] = t(
          "consoleShared.networkSim.err.delayRange",
          { max: NETWORK_SIM_LIMITS.maxDelayMs },
        );
      }

      if (rule.jitterMs !== undefined) {
        if (
          !Number.isInteger(rule.jitterMs) ||
          rule.jitterMs < 0 ||
          rule.jitterMs > NETWORK_SIM_LIMITS.maxDelayMs
        ) {
          errors[`${prefix}.jitterMs`] = t(
            "consoleShared.networkSim.err.jitterRange",
            { max: NETWORK_SIM_LIMITS.maxDelayMs },
          );
        }
      }

      if (rule.actions !== undefined) {
        const actionList = rule.actions
          .split(",")
          .map((a) => a.trim())
          .filter((a) => a.length > 0);

        if (actionList.length > 0) {
          if (actionList.length > NETWORK_SIM_LIMITS.maxActions) {
            errors[`${prefix}.actions`] = t(
              "consoleShared.networkSim.err.tooManyActions",
              { max: NETWORK_SIM_LIMITS.maxActions },
            );
          }

          for (let j = 0; j < actionList.length; j += 1) {
            const action = actionList[j];
            if (action.length > NETWORK_SIM_LIMITS.maxActionLength) {
              errors[`${prefix}.actions`] = t(
                "consoleShared.networkSim.err.actionTooLong",
                { max: NETWORK_SIM_LIMITS.maxActionLength },
              );
              break;
            }
          }
        }
      }
    } else if (rule.type === "manual-disconnect") {
      if (!rule.reconnectDelayMs && rule.reconnectDelayMs !== 0) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRequired",
        );
      } else if (
        !Number.isInteger(rule.reconnectDelayMs) ||
        rule.reconnectDelayMs < 0 ||
        rule.reconnectDelayMs > NETWORK_SIM_LIMITS.maxDelayMs
      ) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRange",
          { max: NETWORK_SIM_LIMITS.maxDelayMs },
        );
      }
    } else if (rule.type === "periodic-disconnect") {
      if (!rule.intervalMs && rule.intervalMs !== 0) {
        errors[`${prefix}.intervalMs`] = t(
          "consoleShared.networkSim.err.intervalRequired",
        );
      } else if (
        !Number.isInteger(rule.intervalMs) ||
        rule.intervalMs < 1 ||
        rule.intervalMs > 2_147_483_647
      ) {
        errors[`${prefix}.intervalMs`] = t(
          "consoleShared.networkSim.err.intervalRange",
        );
      }

      if (rule.intervalJitterMs !== undefined) {
        if (
          !Number.isInteger(rule.intervalJitterMs) ||
          rule.intervalJitterMs < 0 ||
          rule.intervalJitterMs > 2_147_483_647
        ) {
          errors[`${prefix}.intervalJitterMs`] = t(
            "consoleShared.networkSim.err.intervalJitterRange",
          );
        }
      }

      if (!rule.reconnectDelayMs && rule.reconnectDelayMs !== 0) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRequired",
        );
      } else if (
        !Number.isInteger(rule.reconnectDelayMs) ||
        rule.reconnectDelayMs < 0 ||
        rule.reconnectDelayMs > NETWORK_SIM_LIMITS.maxDelayMs
      ) {
        errors[`${prefix}.reconnectDelayMs`] = t(
          "consoleShared.networkSim.err.reconnectRange",
          { max: NETWORK_SIM_LIMITS.maxDelayMs },
        );
      }
    }
  }

  // If there are field-level errors, return them (reject-only)
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  // Build per-CP layer config with overrides, tombstones, and locals
  const rules: Record<string, NetworkSimRule | null> = {};

  for (const { rule } of editableRulesWithIndex) {
    // Handle rules marked for deletion (null in form)
    // In this form, deleted rules are simply not included in editable rules
    // Tombstones are managed by keeping null entries in perCpLayer

    const built = buildRule(rule);
    if (built) rules[rule.id] = built;
  }

  // Add tombstones for disabled entries
  for (const rule of form.rules) {
    if (rule.classification === "disabled-inherited") {
      rules[rule.id] = null;
    }
  }

  // If no editable changes and no tri-state enabled change, return null (full inheritance)
  const hasChanges =
    Object.keys(rules).length > 0 || form.enabled !== undefined;

  if (!hasChanges) {
    return { ok: true, config: null };
  }

  const config: NetworkSimLayerConfig = {
    enabled: form.enabled,
    rules,
  };

  return { ok: true, config };
}
