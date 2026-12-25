// OCPP 2.x display messages (functional block O, O01-O06): the messages a
// CSMS configured with SetDisplayMessage, as the station keeps them. Pure
// domain: the OCPP handlers translate requests into these calls.
import type { SimClock } from "../../shared/clock";
import {
  displayMessageList,
  normalizeDisplayMessages,
  putDisplayMessage,
  removeDisplayMessage,
  type DisplayComponent,
  type DisplayMessage,
  type DisplayMessageContent,
} from "../../../station-kernel/displayMessages";
import type { StationState } from "../services/StationState";
import type { StationTimers } from "../services/StationTimers";

export type { DisplayComponent, DisplayMessage, DisplayMessageContent };

/** The name of the deadline of the earliest `endDateTime`. */
const EXPIRY_TIMER = "displayExpiry";

/** `MessagePriorityEnumType` (2.0.1 and 2.1). */
export const MESSAGE_PRIORITIES = [
  "AlwaysFront",
  "InFront",
  "NormalCycle",
] as const;

/** `MessageFormatEnumType` of 2.0.1; 2.1 adds `QRCODE`. */
export const MESSAGE_FORMATS_V201 = ["ASCII", "HTML", "URI", "UTF8"] as const;
export const MESSAGE_FORMATS_V21 = [...MESSAGE_FORMATS_V201, "QRCODE"] as const;

/** `MessageStateEnumType` of 2.0.1; 2.1 adds `Suspended` and `Discharging`. */
export const MESSAGE_STATES_V201 = [
  "Charging",
  "Faulted",
  "Idle",
  "Unavailable",
] as const;
export const MESSAGE_STATES_V21 = [
  ...MESSAGE_STATES_V201,
  "Suspended",
  "Discharging",
] as const;

/**
 * The most messages a station stores at once unless configured otherwise
 * (`DisplayMessageCtrlr.DisplayMessages` maxLimit, O01.FR.11).
 */
export const DEFAULT_MAX_DISPLAY_MESSAGES = 10;

/** `DisplayMessageStatusEnumType` values the store answers. */
export type SetDisplayMessageStatus =
  | "Accepted"
  | "NotSupportedMessageFormat"
  | "NotSupportedPriority"
  | "NotSupportedState"
  | "UnknownTransaction"
  | "Rejected";

export interface SetDisplayMessageOutcome {
  readonly status: SetDisplayMessageStatus;
  /** Why a non-Accepted answer was given, for `statusInfo` and the log. */
  readonly reason?: string;
  /** The stored message with the same id that the new one replaced (O06). */
  readonly replaced?: DisplayMessage;
  /** AlwaysFront messages the new AlwaysFront one replaced (O01.FR.16). */
  readonly displaced?: readonly DisplayMessage[];
}

/** What the station supports, read on every request: changes apply at once. */
export interface DisplayMessageCapabilities {
  /** `DisplayMessageCtrlr.Enabled`; a disabled station rejects every set. */
  enabled(): boolean;
  /** `DisplayMessageCtrlr.DisplayMessages` maxLimit (O01.FR.11). */
  maxMessages(): number;
  supportedFormats(): readonly string[];
  supportedPriorities(): readonly string[];
  supportedStates(): readonly string[];
  /** Whether `transactionId` is a transaction the station runs (O02.FR.01). */
  knowsTransaction(transactionId: string): boolean;
  /** Whether `display` names a display the station has (O01.FR.22). */
  knowsDisplay(display: DisplayComponent): boolean;
}

/** GetDisplayMessagesRequest filters (O04); omitted ones match everything. */
export interface DisplayMessageFilter {
  readonly ids?: readonly number[];
  readonly priority?: string;
  readonly state?: string;
}

export type DisplayMessageChange =
  | { readonly kind: "set"; readonly message: DisplayMessage }
  | {
      readonly kind: "removed";
      readonly message: DisplayMessage;
      readonly cause: "cleared" | "expired" | "transactionEnded" | "displaced";
    };

/** A stored message and whether it is shown now (O01.FR.06, FR.07). */
export interface DisplayMessageView {
  readonly message: DisplayMessage;
  readonly displayed: boolean;
}

/** The longest delay `setTimeout` keeps; a longer one fires at once. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function timeOf(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
}

function contentsOf(message: DisplayMessage): DisplayMessageContent[] {
  return [message.message, ...(message.messageExtra ?? [])];
}

/**
 * The display messages of one station (O01-O06).
 *
 * - `set` validates a MessageInfoType in the order of the requirements
 *   (priority O01.FR.01, state FR.02, format FR.03, transaction O02.FR.01,
 *   display FR.22, the maximum FR.11) and stores it, replacing a message of
 *   the same id (O06.FR.01) and, for AlwaysFront, the AlwaysFront message
 *   already set (O01.FR.16, O02.FR.18).
 * - A message is removed after its `endDateTime` by the station clock
 *   (O01.FR.07, O02.FR.07) and when its transaction ends (O02.FR.02,
 *   {@link pruneTransactions}).
 * - A message before its `startDateTime` is stored but not displayed
 *   (O01.FR.06, O02.FR.06).
 */
export class DisplayMessageStore {
  private readonly listeners: Array<(change: DisplayMessageChange) => void> =
    [];
  private disposed = false;

  constructor(
    private readonly capabilities: DisplayMessageCapabilities,
    private readonly clock: SimClock,
    private readonly station: StationState,
    private readonly timers: StationTimers,
  ) {
    timers.register(EXPIRY_TIMER, () => {
      this.purgeExpired();
      this.armExpiry();
    });
  }

  /** The stored messages, by increasing id. */
  private get messages(): readonly DisplayMessage[] {
    return displayMessageList(this.station.get("displayMessages"));
  }

  private put(message: DisplayMessage): void {
    this.station.put(
      "displayMessages",
      normalizeDisplayMessages(
        putDisplayMessage(this.station.get("displayMessages"), message),
      ),
    );
  }

  private drop(id: number): void {
    this.station.put(
      "displayMessages",
      normalizeDisplayMessages(
        removeDisplayMessage(this.station.get("displayMessages"), id),
      ),
    );
  }

  /** SetDisplayMessage (O01, O02, O06). */
  set(message: DisplayMessage): SetDisplayMessageOutcome {
    this.purgeExpired();
    const caps = this.capabilities;
    if (!caps.enabled()) {
      return {
        status: "Rejected",
        reason: "DisplayMessageCtrlr.Enabled is false",
      };
    }
    if (!caps.supportedPriorities().includes(message.priority)) {
      return {
        status: "NotSupportedPriority", // O01.FR.01, O02.FR.03
        reason: `priority ${message.priority} is not supported`,
      };
    }
    if (
      message.state !== undefined &&
      !caps.supportedStates().includes(message.state)
    ) {
      return {
        status: "NotSupportedState", // O01.FR.02, O02.FR.04
        reason: `state ${message.state} is not supported`,
      };
    }
    const formats = caps.supportedFormats();
    const badFormat = contentsOf(message).find(
      (c) => !formats.includes(c.format),
    );
    if (badFormat) {
      return {
        status: "NotSupportedMessageFormat", // O01.FR.03, O02.FR.05
        reason: `format ${badFormat.format} is not supported`,
      };
    }
    if (
      message.transactionId !== undefined &&
      !caps.knowsTransaction(message.transactionId)
    ) {
      return {
        status: "UnknownTransaction", // O02.FR.01
        reason: `transaction ${message.transactionId} is not ongoing`,
      };
    }
    if (message.display !== undefined && !caps.knowsDisplay(message.display)) {
      return {
        status: "Rejected", // O01.FR.22
        reason: `the station has no display ${message.display.name}`,
      };
    }
    const replaced = this.messages.find((m) => m.id === message.id);
    const displaced =
      message.priority === "AlwaysFront"
        ? this.messages.filter(
            (m) => m.priority === "AlwaysFront" && m.id !== message.id,
          )
        : [];
    // O01.FR.11 / O02.FR.11: the total after handling this request.
    const total = this.messages.length + (replaced ? 0 : 1) - displaced.length;
    if (total > caps.maxMessages()) {
      return {
        status: "Rejected",
        reason: `the station stores at most ${caps.maxMessages()} messages`,
      };
    }
    for (const old of displaced) this.remove(old, "displaced");
    const stored = structuredClone(message);
    this.put(stored);
    this.emit({ kind: "set", message: stored });
    this.armExpiry();
    return {
      status: "Accepted",
      ...(replaced ? { replaced } : {}),
      ...(displaced.length > 0 ? { displaced } : {}),
    };
  }

  /** ClearDisplayMessage (O05): whether a message with this id existed. */
  clear(id: number): boolean {
    this.purgeExpired();
    const message = this.messages.find((m) => m.id === id);
    if (!message) return false;
    this.remove(message, "cleared");
    this.armExpiry();
    return true;
  }

  /** The stored messages by increasing id. */
  list(): DisplayMessage[] {
    this.purgeExpired();
    return [...this.messages];
  }

  /** Number of stored messages (`DisplayMessageCtrlr.DisplayMessages`). */
  get size(): number {
    this.purgeExpired();
    return this.messages.length;
  }

  /**
   * The messages GetDisplayMessages reports (O03, O04): every given filter
   * must match (`ids` any of them).
   */
  select(filter: DisplayMessageFilter): DisplayMessage[] {
    return this.list().filter(
      (m) =>
        (filter.ids === undefined || filter.ids.includes(m.id)) &&
        (filter.priority === undefined || m.priority === filter.priority) &&
        (filter.state === undefined || m.state === filter.state),
    );
  }

  /**
   * The stored messages with whether each is displayed now: from its
   * `startDateTime` (O01.FR.06) until it is removed.
   */
  views(): DisplayMessageView[] {
    const now = this.clock.now();
    return this.list().map((message) => {
      const start = timeOf(message.startDateTime);
      return { message, displayed: start === undefined || start <= now };
    });
  }

  /**
   * O02.FR.02: remove the messages bound to a transaction that is no longer
   * ongoing. Called on every transaction change of the station.
   */
  pruneTransactions(): void {
    for (const message of [...this.messages]) {
      if (
        message.transactionId !== undefined &&
        !this.capabilities.knowsTransaction(message.transactionId)
      ) {
        this.remove(message, "transactionEnded");
      }
    }
    this.armExpiry();
  }

  /**
   * Messages stored before a restart (O01.FR.10). Stored as they are, without
   * the checks of {@link set} nor change events; expired ones are dropped.
   */
  restore(messages: readonly DisplayMessage[]): void {
    for (const message of messages) {
      this.put(structuredClone(message));
    }
    this.purgeExpired();
    this.armExpiry();
  }

  onChange(listener: (change: DisplayMessageChange) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** Stop the expiry timer for good. */
  dispose(): void {
    this.disposed = true;
    this.timers.cancel(EXPIRY_TIMER);
  }

  /** O01.FR.07, O02.FR.07: drop every message whose `endDateTime` passed. */
  private purgeExpired(): void {
    const now = this.clock.now();
    for (const message of [...this.messages]) {
      const end = timeOf(message.endDateTime);
      if (end !== undefined && end <= now) this.remove(message, "expired");
    }
  }

  private remove(
    message: DisplayMessage,
    cause: "cleared" | "expired" | "transactionEnded" | "displaced",
  ): void {
    this.drop(message.id);
    this.emit({ kind: "removed", message, cause });
  }

  /** One deadline, at the earliest `endDateTime`, so a message goes on time. */
  private armExpiry(): void {
    this.timers.cancel(EXPIRY_TIMER);
    if (this.disposed) return;
    let earliest: number | undefined;
    for (const message of this.messages) {
      const end = timeOf(message.endDateTime);
      if (end !== undefined && (earliest === undefined || end < earliest)) {
        earliest = end;
      }
    }
    if (earliest === undefined) return;
    // Timers take at most 2^31-1 ms; a later end re-arms when this one fires.
    const delay = Math.min(
      MAX_TIMER_DELAY_MS,
      Math.max(1, earliest - this.clock.now()),
    );
    this.timers.arm(EXPIRY_TIMER, delay, { unref: true });
  }

  private emit(change: DisplayMessageChange): void {
    for (const listener of [...this.listeners]) listener(change);
  }
}
