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
import type { ConfigurationStore } from "./ConfigurationStore";

/** Add the DisplayMessageCtrlr keys to `store` (stored overrides applied):
 *  every priority and every format of the station's version. */
export function defineDisplayMessageKeys(
  store: ConfigurationStore,
  ocppVersion: string,
): void {
  const keys = CustomConfigurationKeys;
  store.defineKey({ key: keys.DisplayMessageEnabled, value: true });
  store.defineKey({
    key: keys.DisplayMessageSupportedFormats,
    value: [
      ...(ocppVersion === OCPP_2_1
        ? MESSAGE_FORMATS_V21
        : MESSAGE_FORMATS_V201),
    ],
  });
  store.defineKey({
    key: keys.DisplayMessageSupportedPriorities,
    value: [...MESSAGE_PRIORITIES],
  });
}
