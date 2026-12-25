// Device Model variable table: DisplayMessageCtrlr (2.0.1 Part 2 §2.12,
// 2.1 Part 2 §2.13), the display messages of O01-O06. Published only by a
// station whose chargerCapabilities name `displayMessages` (`optional`).
import type { DeviceModelVariableDef } from "./DeviceModelRegistry";
import {
  DEFAULT_MAX_DISPLAY_MESSAGES,
  MESSAGE_FORMATS_V201,
  MESSAGE_FORMATS_V21,
  MESSAGE_PRIORITIES,
} from "../display/DisplayMessageStore";
import { persistent, runtime } from "./deviceModelVariableHelpers";

/** The runtime key holding the number of stored display messages. */
export const DISPLAY_MESSAGES_COUNT_KEY = "DisplayMessages";

export const DISPLAY_MESSAGE_VARIABLES: readonly DeviceModelVariableDef[] = [
  // Available is in variablesFeatureCtrlrs: every station reports it, false
  // unless it enables the block.
  // §2.12.1.
  persistent("DisplayMessageCtrlr", "Enabled", "DisplayMessageEnabled", {
    sharedWith16: false,
    mutability: "ReadWrite",
    dataType: "boolean",
    default: true,
    optional: true,
    effect:
      "While false, SetDisplayMessage is answered Rejected; the stored messages stay.",
  }),
  // §2.12.3 NumberOfDisplayMessages: the messages stored now; maxLimit is
  // the most the station stores (O01.FR.11).
  runtime(
    "DisplayMessageCtrlr",
    "DisplayMessages",
    DISPLAY_MESSAGES_COUNT_KEY,
    {
      dataType: "integer",
      min: 0,
      max: DEFAULT_MAX_DISPLAY_MESSAGES,
      optional: true,
    },
  ),
  // §2.12.4: on 2.1 the value also lists QRCODE. The table has one
  // valuesList for both versions, so it names every format either has: the
  // 2.1 value must stay inside it.
  persistent(
    "DisplayMessageCtrlr",
    "SupportedFormats",
    "DisplayMessageSupportedFormats",
    {
      sharedWith16: false,
      mutability: "ReadOnly",
      dataType: "MemberList",
      valuesList: MESSAGE_FORMATS_V21,
      default: MESSAGE_FORMATS_V201,
      optional: true,
    },
  ),
  // §2.12.5.
  persistent(
    "DisplayMessageCtrlr",
    "SupportedPriorities",
    "DisplayMessageSupportedPriorities",
    {
      sharedWith16: false,
      mutability: "ReadOnly",
      dataType: "MemberList",
      valuesList: MESSAGE_PRIORITIES,
      default: MESSAGE_PRIORITIES,
      optional: true,
    },
  ),
];
