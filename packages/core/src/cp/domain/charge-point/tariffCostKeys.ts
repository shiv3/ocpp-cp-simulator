// OCPP 2.x TariffCostCtrlr (Part 2 §2.10) as ConfigurationStore keys. They
// exist only on a station whose chargerCapabilities name `tariffCost`.
import type {
  BooleanConfigurationKey,
  Configuration,
  StringConfigurationKey,
} from "./Configuration";
import type { ConfigurationStore } from "./ConfigurationStore";

/** `chargerCapabilities.tariffCost`: the initial ReadWrite values. */
export interface TariffCostCapability {
  /** ISO 4217 code (`Currency`); default `EUR`. */
  readonly currency?: string;
  /** `TariffFallbackMessage` (I04); default empty, nothing shown. */
  readonly tariffFallbackMessage?: string;
  /** `TotalCostFallbackMessage` (I05); default empty, nothing shown. */
  readonly totalCostFallbackMessage?: string;
}

/** Part 2 gives no default currency. */
export const DEFAULT_TARIFF_COST_CURRENCY = "EUR";
/** `maxLimit` of the two fallback messages (§2.10.3, §2.10.6). */
export const TARIFF_COST_MESSAGE_MAX = 255;

/** The store keys behind the TariffCostCtrlr variables. */
export const TARIFF_COST_KEYS = {
  tariffAvailable: "TariffAvailable",
  tariffEnabled: "TariffEnabled",
  costAvailable: "CostAvailable",
  costEnabled: "CostEnabled",
  currency: "TariffCostCurrency",
  tariffFallbackMessage: "TariffFallbackMessage",
  totalCostFallbackMessage: "TotalCostFallbackMessage",
} as const;

const CURRENCY = /^[A-Z]{3}$/;

const readOnlyBoolean = (name: string): BooleanConfigurationKey => ({
  name,
  required: false,
  readonly: true,
  type: "boolean",
});

const writableString = (name: string): StringConfigurationKey => ({
  name,
  required: false,
  readonly: false,
  type: "string",
});

/** The TariffCostCtrlr entries of a station with `capability`. */
export function tariffCostConfiguration(
  capability: TariffCostCapability,
): Configuration {
  const k = TARIFF_COST_KEYS;
  return [
    // Available / Enabled: the display is there and on; ReadOnly, which
    // §2.10.2 / §2.10.5 allow.
    ...[k.tariffAvailable, k.tariffEnabled, k.costAvailable, k.costEnabled].map(
      (name) => ({ key: readOnlyBoolean(name), value: true }),
    ),
    {
      key: writableString(k.currency),
      value: capability.currency ?? DEFAULT_TARIFF_COST_CURRENCY,
    },
    {
      key: writableString(k.tariffFallbackMessage),
      value: capability.tariffFallbackMessage ?? "",
    },
    {
      key: writableString(k.totalCostFallbackMessage),
      value: capability.totalCostFallbackMessage ?? "",
    },
  ];
}

/**
 * Add the TariffCostCtrlr keys to `store` (their stored overrides applied)
 * and refuse values outside the variables' limits: a currency that is not a
 * three-letter code, a message longer than 255 characters.
 */
export function defineTariffCostKeys(
  store: ConfigurationStore,
  capability: TariffCostCapability,
): void {
  for (const entry of tariffCostConfiguration(capability)) {
    store.defineKey(entry);
  }
  store.setChangeGuard(
    TARIFF_COST_KEYS.currency,
    (_current, next) => typeof next === "string" && CURRENCY.test(next),
  );
  for (const name of [
    TARIFF_COST_KEYS.tariffFallbackMessage,
    TARIFF_COST_KEYS.totalCostFallbackMessage,
  ]) {
    store.setChangeGuard(
      name,
      (_current, next) =>
        typeof next === "string" && next.length <= TARIFF_COST_MESSAGE_MAX,
    );
  }
}

/** Why `value` is not a usable `tariffCost` capability, or `null`. */
export function tariffCostCapabilityProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "tariffCost must be an object";
  }
  const v = value as Record<string, unknown>;
  if (
    v.currency !== undefined &&
    (typeof v.currency !== "string" || !CURRENCY.test(v.currency))
  ) {
    return "tariffCost.currency must be an ISO 4217 code such as EUR";
  }
  for (const field of ["tariffFallbackMessage", "totalCostFallbackMessage"]) {
    const message = v[field];
    if (
      message !== undefined &&
      (typeof message !== "string" || message.length > TARIFF_COST_MESSAGE_MAX)
    ) {
      return `tariffCost.${field} must be a string of at most ${TARIFF_COST_MESSAGE_MAX} characters`;
    }
  }
  return null;
}
