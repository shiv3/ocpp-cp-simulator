// Device Model variable table: TariffCostCtrlr (OCPP 2.0.1 Part 2 §2.10,
// block I). Published only by a station whose chargerCapabilities name
// `tariffCost` (`optIn`); the keys come from `defineTariffCostKeys`.
import type { DeviceModelVariableDef } from "./DeviceModelRegistry";
import {
  DEFAULT_TARIFF_COST_CURRENCY,
  TARIFF_COST_KEYS,
  TARIFF_COST_MESSAGE_MAX,
} from "../charge-point/tariffCostKeys";
import { persistent } from "./deviceModelVariableHelpers";

const OPT_IN = "chargerCapabilities.tariffCost";

const readOnlyTrue = (
  variable: string,
  instance: string,
  valueKey: string,
): DeviceModelVariableDef =>
  persistent("TariffCostCtrlr", variable, valueKey, {
    instance,
    sharedWith16: false,
    mutability: "ReadOnly",
    dataType: "boolean",
    default: true,
    optIn: OPT_IN,
  });

export const TARIFF_COST_VARIABLES: readonly DeviceModelVariableDef[] = [
  // §2.10.1, §2.10.2, §2.10.4, §2.10.5: the station has the display and it
  // is on. Enabled may be ReadOnly.
  readOnlyTrue("Available", "Tariff", TARIFF_COST_KEYS.tariffAvailable),
  readOnlyTrue("Enabled", "Tariff", TARIFF_COST_KEYS.tariffEnabled),
  readOnlyTrue("Available", "Cost", TARIFF_COST_KEYS.costAvailable),
  readOnlyTrue("Enabled", "Cost", TARIFF_COST_KEYS.costEnabled),
  // §2.10.7
  persistent("TariffCostCtrlr", "Currency", TARIFF_COST_KEYS.currency, {
    sharedWith16: false,
    mutability: "ReadWrite",
    dataType: "string",
    maxLimit: 3,
    default: DEFAULT_TARIFF_COST_CURRENCY,
    optIn: OPT_IN,
    effect: "The ISO 4217 currency the shown costs are in.",
  }),
  // §2.10.3, I04.FR.01/02
  persistent(
    "TariffCostCtrlr",
    "TariffFallbackMessage",
    TARIFF_COST_KEYS.tariffFallbackMessage,
    {
      sharedWith16: false,
      mutability: "ReadWrite",
      dataType: "string",
      maxLimit: TARIFF_COST_MESSAGE_MAX,
      default: "",
      optIn: OPT_IN,
      effect:
        "Shown as the tariff of a transaction that starts without a driver-specific tariff.",
    },
  ),
  // §2.10.6, I05.FR.01/02
  persistent(
    "TariffCostCtrlr",
    "TotalCostFallbackMessage",
    TARIFF_COST_KEYS.totalCostFallbackMessage,
    {
      sharedWith16: false,
      mutability: "ReadWrite",
      dataType: "string",
      maxLimit: TARIFF_COST_MESSAGE_MAX,
      default: "",
      optIn: OPT_IN,
      effect:
        "Shown instead of the total cost when a transaction ends while the station is offline.",
    },
  ),
];
