// OCPP 2.x DisplayMessageCtrlr (Part 2 §2.12) as ConfigurationStore keys.
// They exist only on a station whose chargerCapabilities name
// `displayMessages`; without it the keys are unknown and SetDisplayMessage
// is Rejected.
import { OCPP_2_1 } from "../types/OcppVersion";
import {
  MESSAGE_FORMATS_V201,
  MESSAGE_FORMATS_V21,
  MESSAGE_PRIORITIES,
} from "../display/DisplayMessageStore";
import { CustomConfigurationKeys } from "./configurationKeysCustom";
import type { Configuration } from "./Configuration";
import type { ConfigurationStore } from "./ConfigurationStore";

/** The DisplayMessageCtrlr entries of a station: every priority and every
 *  format of its version. */
export function displayMessageConfiguration(
  ocppVersion: string,
): Configuration {
  const keys = CustomConfigurationKeys;
  return [
    { key: keys.DisplayMessageEnabled, value: true },
    {
      key: keys.DisplayMessageSupportedFormats,
      value: [
        ...(ocppVersion === OCPP_2_1
          ? MESSAGE_FORMATS_V21
          : MESSAGE_FORMATS_V201),
      ],
    },
    {
      key: keys.DisplayMessageSupportedPriorities,
      value: [...MESSAGE_PRIORITIES],
    },
  ];
}

/** Add the DisplayMessageCtrlr keys to `store` (stored overrides applied). */
export function defineDisplayMessageKeys(
  store: ConfigurationStore,
  ocppVersion: string,
): void {
  for (const entry of displayMessageConfiguration(ocppVersion)) {
    store.defineKey(entry);
  }
}
