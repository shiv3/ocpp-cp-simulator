import { deriveSeed32 } from "../../../shared/SeededRng";
import { MAX_TIMER_MS } from "../../../shared/timers";
import type {
  DropRule,
  DuplicateRule,
  LatencyRule,
  ManualDisconnectRule,
  NetworkSimRule,
  PeriodicDisconnectRule,
  ResolvedNetworkSimConfig,
} from "../../../domain/transport/networkSim";
import { NETWORK_SIM_LIMITS } from "./limits";
import {
  nullRecord,
  SnapshotError,
  snapshotOwnSerializableValue,
  type SnapshotBudget,
} from "./snapshot";

export { MAX_TIMER_MS };
export type {
  DropRule,
  DuplicateRule,
  LatencyRule,
  ManualDisconnectRule,
  NetworkSimRule,
  PeriodicDisconnectRule,
  ResolvedNetworkSimConfig,
};

export { NETWORK_SIM_LIMITS };

export interface NetworkSimLayerConfig {
  enabled?: boolean;
  seed?: number;
  rules: Record<string, NetworkSimRule | null>;
}

export type ValidationResult =
  { ok: true; config: NetworkSimLayerConfig } | { ok: false; errors: string[] };

const FORBIDDEN_RULE_IDS = new Set(["__proto__", "constructor", "prototype"]);

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const rejectUnknownFields = (
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: string[],
): void => {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      errors.push(`${path}.${key}: unknown field`);
    }
  }
};

const parseInteger = (
  value: unknown,
  path: string,
  minimum: number,
  maximum: number,
  errors: string[],
): number | undefined => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    Object.is(value, -0) ||
    value < minimum ||
    value > maximum
  ) {
    errors.push(
      `${path}: expected a finite integer from ${minimum} to ${maximum}`,
    );
    return undefined;
  }

  return value;
};

const parseProbability = (
  value: unknown,
  path: string,
  errors: string[],
): number | undefined => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    value < 0 ||
    value > 1
  ) {
    errors.push(`${path}: expected a finite number from 0 to 1`);
    return undefined;
  }
  return value;
};

const parseMatch = (
  value: unknown,
  path: string,
  errors: string[],
): { actions: string[] } | undefined => {
  if (!isPlainRecord(value)) {
    errors.push(`${path}: expected an object`);
    return undefined;
  }

  rejectUnknownFields(value, new Set(["actions"]), path, errors);
  const parsed = nullRecord<unknown>() as { actions?: string[] };
  const actions = hasOwn(value, "actions") ? value.actions : undefined;

  if (!Array.isArray(actions)) {
    errors.push(`${path}.actions: expected an array`);
    return undefined;
  }
  if (actions.length === 0 || actions.length > NETWORK_SIM_LIMITS.maxActions) {
    errors.push(
      `${path}.actions: expected 1 to ${NETWORK_SIM_LIMITS.maxActions} entries`,
    );
  }

  const parsedActions: string[] = [];
  for (let index = 0; index < actions.length; index += 1) {
    const action = hasOwn(actions, String(index)) ? actions[index] : undefined;
    if (
      typeof action !== "string" ||
      action.length === 0 ||
      action.length > NETWORK_SIM_LIMITS.maxActionLength
    ) {
      errors.push(
        `${path}.actions[${index}]: expected a non-empty string of at most ${NETWORK_SIM_LIMITS.maxActionLength} characters`,
      );
      continue;
    }
    parsedActions.push(action);
  }
  parsed.actions = parsedActions;

  return parsed as { actions: string[] };
};

const parseLatencyRule = (
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): LatencyRule => {
  rejectUnknownFields(
    value,
    new Set(["type", "direction", "match", "delayMs", "jitterMs"]),
    path,
    errors,
  );
  const parsed = nullRecord<unknown>() as unknown as LatencyRule;
  parsed.type = "latency";

  const delayMs = parseInteger(
    hasOwn(value, "delayMs") ? value.delayMs : undefined,
    `${path}.delayMs`,
    0,
    NETWORK_SIM_LIMITS.maxDelayMs,
    errors,
  );
  if (delayMs !== undefined) {
    parsed.delayMs = delayMs;
  }

  if (hasOwn(value, "jitterMs")) {
    const jitterMs = parseInteger(
      value.jitterMs,
      `${path}.jitterMs`,
      0,
      NETWORK_SIM_LIMITS.maxDelayMs,
      errors,
    );
    if (jitterMs !== undefined) {
      parsed.jitterMs = jitterMs;
    }
  }

  if (hasOwn(value, "direction")) {
    if (
      value.direction !== "upstream" &&
      value.direction !== "downstream" &&
      value.direction !== "both"
    ) {
      errors.push(
        `${path}.direction: expected "upstream", "downstream", or "both"`,
      );
    } else {
      parsed.direction = value.direction;
    }
  }

  if (hasOwn(value, "match")) {
    const match = parseMatch(value.match, `${path}.match`, errors);
    if (match !== undefined) {
      parsed.match = match;
    }
  }

  return parsed;
};

const parseFrameFaultRule = <T extends DropRule | DuplicateRule>(
  type: T["type"],
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): T => {
  rejectUnknownFields(
    value,
    new Set(["type", "direction", "match", "probability"]),
    path,
    errors,
  );
  const parsed = nullRecord<unknown>() as unknown as T;
  parsed.type = type;

  const probability = parseProbability(
    hasOwn(value, "probability") ? value.probability : undefined,
    `${path}.probability`,
    errors,
  );
  if (probability !== undefined) {
    parsed.probability = probability;
  }

  if (hasOwn(value, "direction")) {
    if (
      value.direction !== "upstream" &&
      value.direction !== "downstream" &&
      value.direction !== "both"
    ) {
      errors.push(
        `${path}.direction: expected "upstream", "downstream", or "both"`,
      );
    } else {
      parsed.direction = value.direction;
    }
  }

  if (hasOwn(value, "match")) {
    const match = parseMatch(value.match, `${path}.match`, errors);
    if (match !== undefined) {
      parsed.match = match;
    }
  }

  return parsed;
};

const parseManualDisconnectRule = (
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): ManualDisconnectRule => {
  rejectUnknownFields(
    value,
    new Set(["type", "reconnectDelayMs"]),
    path,
    errors,
  );
  const parsed = nullRecord<unknown>() as unknown as ManualDisconnectRule;
  parsed.type = "manual-disconnect";
  const reconnectDelayMs = parseInteger(
    hasOwn(value, "reconnectDelayMs") ? value.reconnectDelayMs : undefined,
    `${path}.reconnectDelayMs`,
    0,
    NETWORK_SIM_LIMITS.maxDelayMs,
    errors,
  );
  if (reconnectDelayMs !== undefined) {
    parsed.reconnectDelayMs = reconnectDelayMs;
  }
  return parsed;
};

const parsePeriodicDisconnectRule = (
  value: Record<string, unknown>,
  path: string,
  errors: string[],
): PeriodicDisconnectRule => {
  rejectUnknownFields(
    value,
    new Set(["type", "intervalMs", "intervalJitterMs", "reconnectDelayMs"]),
    path,
    errors,
  );
  const parsed = nullRecord<unknown>() as unknown as PeriodicDisconnectRule;
  parsed.type = "periodic-disconnect";

  const intervalMs = parseInteger(
    hasOwn(value, "intervalMs") ? value.intervalMs : undefined,
    `${path}.intervalMs`,
    1,
    MAX_TIMER_MS,
    errors,
  );
  if (intervalMs !== undefined) {
    parsed.intervalMs = intervalMs;
  }

  if (hasOwn(value, "intervalJitterMs")) {
    const intervalJitterMs = parseInteger(
      value.intervalJitterMs,
      `${path}.intervalJitterMs`,
      0,
      MAX_TIMER_MS,
      errors,
    );
    if (intervalJitterMs !== undefined) {
      parsed.intervalJitterMs = intervalJitterMs;
    }
  }

  const reconnectDelayMs = parseInteger(
    hasOwn(value, "reconnectDelayMs") ? value.reconnectDelayMs : undefined,
    `${path}.reconnectDelayMs`,
    0,
    NETWORK_SIM_LIMITS.maxDelayMs,
    errors,
  );
  if (reconnectDelayMs !== undefined) {
    parsed.reconnectDelayMs = reconnectDelayMs;
  }

  return parsed;
};

const parseRule = (
  value: unknown,
  path: string,
  errors: string[],
): NetworkSimRule | null | undefined => {
  if (value === null) {
    return null;
  }
  if (!isPlainRecord(value)) {
    errors.push(`${path}: expected a rule object or null`);
    return undefined;
  }

  const type = hasOwn(value, "type") ? value.type : undefined;
  switch (type) {
    case "latency":
      return parseLatencyRule(value, path, errors);
    case "drop":
      return parseFrameFaultRule<DropRule>("drop", value, path, errors);
    case "duplicate":
      return parseFrameFaultRule<DuplicateRule>(
        "duplicate",
        value,
        path,
        errors,
      );
    case "manual-disconnect":
      return parseManualDisconnectRule(value, path, errors);
    case "periodic-disconnect":
      return parsePeriodicDisconnectRule(value, path, errors);
    default:
      errors.push(
        `${path}.type: expected "latency", "drop", "duplicate", "manual-disconnect", or "periodic-disconnect"`,
      );
      rejectUnknownFields(value, new Set(["type"]), path, errors);
      return undefined;
  }
};

const validateSerializedSize = (value: unknown, errors: string[]): void => {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      errors.push("config serialized form is unavailable");
      return;
    }
    if (
      new TextEncoder().encode(serialized).byteLength >
      NETWORK_SIM_LIMITS.maxSerializedBytes
    ) {
      errors.push(
        `config serialized form exceeds ${NETWORK_SIM_LIMITS.maxSerializedBytes} UTF-8 bytes`,
      );
    }
  } catch {
    errors.push("config serialized form is invalid");
  }
};

export function validateLayerConfig(value: unknown): ValidationResult {
  const errors: string[] = [];
  let snapshot: unknown;
  try {
    const budget: SnapshotBudget = {
      nodes: 0,
      serializedBytes: 0,
      seen: new WeakMap(),
      errors,
    };
    snapshot = snapshotOwnSerializableValue(value, budget, "config", 0).value;
  } catch (error) {
    errors.push(
      error instanceof SnapshotError
        ? error.message
        : "config snapshot could not be created",
    );
    return { ok: false, errors };
  }

  validateSerializedSize(snapshot, errors);

  if (!isPlainRecord(snapshot)) {
    errors.push("config: expected an object");
    return { ok: false, errors };
  }

  rejectUnknownFields(
    snapshot,
    new Set(["enabled", "seed", "rules"]),
    "config",
    errors,
  );
  const parsed = nullRecord<unknown>() as unknown as NetworkSimLayerConfig;

  if (hasOwn(snapshot, "enabled")) {
    if (typeof snapshot.enabled !== "boolean") {
      errors.push("config.enabled: expected a boolean");
    } else {
      parsed.enabled = snapshot.enabled;
    }
  }

  if (hasOwn(snapshot, "seed")) {
    const seed = parseInteger(
      snapshot.seed,
      "config.seed",
      0,
      4_294_967_295,
      errors,
    );
    if (seed !== undefined) {
      parsed.seed = seed;
    }
  }

  const rules = nullRecord<NetworkSimRule | null>();
  parsed.rules = rules;
  if (!hasOwn(snapshot, "rules")) {
    errors.push("config.rules: required");
  } else if (!isPlainRecord(snapshot.rules)) {
    errors.push("config.rules: expected an object");
  } else {
    const ruleIds = Object.keys(snapshot.rules);
    if (ruleIds.length > NETWORK_SIM_LIMITS.maxRulesPerLayer) {
      errors.push(
        `config.rules: at most ${NETWORK_SIM_LIMITS.maxRulesPerLayer} rules are allowed`,
      );
    }

    for (const ruleId of ruleIds) {
      const path = `config.rules.${ruleId}`;
      if (
        ruleId.length === 0 ||
        ruleId.length > NETWORK_SIM_LIMITS.maxIdLength
      ) {
        errors.push(
          `${path}: rule id must be non-empty and at most ${NETWORK_SIM_LIMITS.maxIdLength} characters`,
        );
      }
      if (FORBIDDEN_RULE_IDS.has(ruleId)) {
        errors.push(`${path}: forbidden rule id`);
      }

      const rule = parseRule(snapshot.rules[ruleId], path, errors);
      if (rule !== undefined) {
        rules[ruleId] = rule;
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, config: parsed };
}

export function resolveNetworkSimConfig(
  globalLayer: NetworkSimLayerConfig | null,
  perCharger: NetworkSimLayerConfig | null,
  chargePointId: string,
): ResolvedNetworkSimConfig {
  const rules = nullRecord<NetworkSimRule>();

  if (globalLayer !== null) {
    for (const ruleId of Object.keys(globalLayer.rules)) {
      const rule = globalLayer.rules[ruleId];
      if (rule !== null) {
        rules[ruleId] = rule;
      }
    }
  }

  if (perCharger !== null) {
    for (const ruleId of Object.keys(perCharger.rules)) {
      const rule = perCharger.rules[ruleId];
      if (rule === null) {
        delete rules[ruleId];
      } else {
        rules[ruleId] = rule;
      }
    }
  }

  const resolvedRuleCount = Object.keys(rules).length;
  if (resolvedRuleCount > NETWORK_SIM_LIMITS.maxResolvedRules) {
    throw new Error(
      `Resolved network simulation config exceeds the ${NETWORK_SIM_LIMITS.maxResolvedRules}-rule invariant`,
    );
  }

  const globalSeed = globalLayer?.seed ?? 1;
  const resolved = nullRecord<unknown>() as unknown as ResolvedNetworkSimConfig;
  resolved.enabled = perCharger?.enabled ?? globalLayer?.enabled ?? false;
  resolved.seed = perCharger?.seed ?? deriveSeed32(globalSeed, chargePointId);
  resolved.rules = rules;
  return resolved;
}
