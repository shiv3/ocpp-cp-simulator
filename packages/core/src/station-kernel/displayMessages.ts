/**
 * The display messages of a station as state (docs/analyses/station-core.md,
 * slice `displayMessages`, OCPP 2.x functional block O): the `MessageInfoType`
 * each SetDisplayMessage stored, kept whole (2.1 `messageExtra` and
 * `customData` included), by increasing id. Plain JSON, absent from the
 * document while the station holds no message. Every change is a pure
 * function from the slice to the next one.
 *
 * The expiry deadline is the `timers` slice's (`displayExpiry`), armed by
 * `DisplayMessageStore`, the window onto this slice.
 *
 * Nothing in this directory may import anything outside it.
 */

/** `MessageContentType`. */
export interface DisplayMessageContent {
  readonly format: string;
  readonly language?: string;
  readonly content: string;
  readonly [extra: string]: unknown;
}

/** `ComponentType` of `MessageInfoType.display`. */
export interface DisplayComponent {
  readonly name: string;
  readonly instance?: string;
  readonly evse?: { readonly id: number; readonly connectorId?: number };
  readonly [extra: string]: unknown;
}

/** `MessageInfoType` as the CSMS sent it. */
export interface DisplayMessage {
  readonly id: number;
  readonly priority: string;
  readonly state?: string;
  readonly startDateTime?: string;
  readonly endDateTime?: string;
  readonly transactionId?: string;
  readonly display?: DisplayComponent;
  readonly message: DisplayMessageContent;
  readonly messageExtra?: readonly DisplayMessageContent[];
  readonly [extra: string]: unknown;
}

/** The messages by increasing id. */
export type DisplayMessagesState = readonly DisplayMessage[];

const NONE: DisplayMessagesState = [];

export function displayMessageList(
  state: DisplayMessagesState | undefined,
): DisplayMessagesState {
  return state ?? NONE;
}

/** The slice for a list that holds nothing: absent. */
export function normalizeDisplayMessages(
  list: DisplayMessagesState,
): DisplayMessagesState | undefined {
  return list.length === 0 ? undefined : list;
}

/** Store `message`, replacing the one with its id (O06.FR.01). */
export function putDisplayMessage(
  state: DisplayMessagesState | undefined,
  message: DisplayMessage,
): DisplayMessagesState {
  return [
    ...displayMessageList(state).filter((m) => m.id !== message.id),
    message,
  ].sort((a, b) => a.id - b.id);
}

/** The list without the message `id`. */
export function removeDisplayMessage(
  state: DisplayMessagesState | undefined,
  id: number,
): DisplayMessagesState {
  return displayMessageList(state).filter((m) => m.id !== id);
}
