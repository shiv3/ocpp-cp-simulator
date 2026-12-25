// The SmartChargingCtrlr switches of the external limit reporting (#931,
// K11-K13) as ConfigurationStore keys. They exist only on a station whose
// chargerCapabilities name `externalLimits`; without them nothing is reported.
import { CustomConfigurationKeys } from "./configurationKeysCustom";
import type { Configuration } from "./Configuration";
import type { ConfigurationStore } from "./ConfigurationStore";

/** The entries of a station with the capability: reporting off, no schedule,
 *  every change significant. */
export function externalLimitConfiguration(): Configuration {
  const keys = CustomConfigurationKeys;
  return [
    { key: keys.ExternalControlSignalsEnabled, value: false },
    { key: keys.NotifyChargingLimitWithSchedules, value: false },
    { key: keys.LimitChangeSignificance, value: "0" },
  ];
}

/** Add the keys to `store` (stored overrides applied). */
export function defineExternalLimitKeys(store: ConfigurationStore): void {
  for (const entry of externalLimitConfiguration()) store.defineKey(entry);
}
