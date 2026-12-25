import type { ConfigurationStore } from "../charge-point/ConfigurationStore";
import type { Connector } from "../connector/Connector";
import { OCPP_2_1 } from "../types/OcppVersion";
import {
  DEFAULT_MAX_DISPLAY_MESSAGES,
  MESSAGE_FORMATS_V201,
  MESSAGE_FORMATS_V21,
  MESSAGE_PRIORITIES,
  MESSAGE_STATES_V201,
  MESSAGE_STATES_V21,
  type DisplayComponent,
  type DisplayMessageCapabilities,
} from "./DisplayMessageStore";

/** The component name of the station's one display (O01.FR.20-23). */
export const MAIN_DISPLAY_COMPONENT = "Display";

export interface DisplayMessageCapabilitiesHost {
  readonly ocppVersion: string;
  readonly connectors: () => ReadonlyMap<number, Connector>;
  /** The DisplayMessageCtrlr keys; undefined while the station is built. */
  readonly configuration: () => ConfigurationStore | undefined;
}

/**
 * What a simulated station supports: the DisplayMessageCtrlr variables
 * (`Enabled` true, `SupportedFormats`, `SupportedPriorities`; every value
 * of the version when absent). A station without the `displayMessages`
 * capability has none of them and rejects every SetDisplayMessage. It has every
 * state of its version, {@link DEFAULT_MAX_DISPLAY_MESSAGES} messages, one
 * main display (component `Display`, no instance, no EVSE), and the
 * transactions that run on its connectors (O02.FR.01).
 */
export function displayMessageCapabilities(
  host: DisplayMessageCapabilitiesHost,
): DisplayMessageCapabilities {
  const v21 = host.ocppVersion === OCPP_2_1;
  return {
    // The key exists only on a station with the display capability.
    enabled: () =>
      host.configuration()?.getBoolean("DisplayMessageEnabled") === true,
    maxMessages: () => DEFAULT_MAX_DISPLAY_MESSAGES,
    supportedFormats: () =>
      host.configuration()?.getArray("DisplayMessageSupportedFormats") ??
      (v21 ? MESSAGE_FORMATS_V21 : MESSAGE_FORMATS_V201),
    supportedPriorities: () =>
      host.configuration()?.getArray("DisplayMessageSupportedPriorities") ??
      MESSAGE_PRIORITIES,
    supportedStates: () => (v21 ? MESSAGE_STATES_V21 : MESSAGE_STATES_V201),
    knowsTransaction: (transactionId) =>
      [...host.connectors().values()].some(
        (c) =>
          c.hasRunningTransaction &&
          c.transaction?.cpTransactionId === transactionId,
      ),
    knowsDisplay: (display: DisplayComponent) =>
      display.name === MAIN_DISPLAY_COMPONENT &&
      display.instance === undefined &&
      display.evse === undefined,
  };
}
