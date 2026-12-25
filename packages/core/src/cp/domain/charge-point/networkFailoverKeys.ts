// The OCPPCommCtrlr network profile failover variables (#1155, B09 and B10)
// as ConfigurationStore keys. They exist only on a station whose
// chargerCapabilities name `networkFailover`; without them the station
// connects to its own URL.
import {
  DEFAULT_NETWORK_PROFILE_CONNECTION_ATTEMPTS,
  NO_ACTIVE_NETWORK_PROFILE,
} from "../security/networkProfileFailover";
import { CustomConfigurationKeys } from "./configurationKeysCustom";
import type { Configuration } from "./Configuration";
import type { ConfigurationStore } from "./ConfigurationStore";

/** The entries of a station with the capability: no priority list (own URL),
 *  the default number of attempts, no active profile. */
export function networkFailoverConfiguration(): Configuration {
  const keys = CustomConfigurationKeys;
  return [
    { key: keys.NetworkConfigurationPriority, value: "" },
    {
      key: keys.NetworkProfileConnectionAttempts,
      value: DEFAULT_NETWORK_PROFILE_CONNECTION_ATTEMPTS,
    },
    { key: keys.ActiveNetworkProfile, value: NO_ACTIVE_NETWORK_PROFILE },
  ];
}

/** Add the keys to `store` (stored overrides applied). */
export function defineNetworkFailoverKeys(store: ConfigurationStore): void {
  for (const entry of networkFailoverConfiguration()) store.defineKey(entry);
}
