// OCPP 2.x display messages (functional block O, O01-O06): the messages a
// CSMS configured with SetDisplayMessage, as the station keeps them. Pure
// domain: the OCPP handlers translate requests into these calls.
import type { SimClock, TimerHandle } from "../../shared/clock";
import { realClock, unrefTimerHandle } from "../../shared/clock";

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

/**
 * `MessageInfoType` as the CSMS sent it. It is kept whole (2.1
 * `messageExtra`, `customData` included), so a NotifyDisplayMessages of the
 * same version reports exactly what was set.
 */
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
  private readonly messages = new Map<number, DisplayMessage>();
  private readonly listeners: Array<(change: DisplayMessageChange) => void> =
    [];
  private expiryTimer: TimerHandle | undefined;
  private disposed = false;

  constructor(
    private readonly capabilities: DisplayMessageCapabilities,
    private readonly clock: SimClock = realClock,
  ) {}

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
    const replaced = this.messages.get(message.id);
    const displaced =
      message.priority === "AlwaysFront"
        ? [...this.messages.values()].filter(
            (m) => m.priority === "AlwaysFront" && m.id !== message.id,
          )
        : [];
    // O01.FR.11 / O02.FR.11: the total after handling this request.
    const total = this.messages.size + (replaced ? 0 : 1) - displaced.length;
    if (total > caps.maxMessages()) {
      return {
        status: "Rejected",
        reason: `the station stores at most ${caps.maxMessages()} messages`,
      };
    }
    for (const old of displaced) this.remove(old, "displaced");
    const stored = structuredClone(message);
    this.messages.set(stored.id, stored);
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
    const message = this.messages.get(id);
    if (!message) return false;
    this.remove(message, "cleared");
    this.armExpiry();
    return true;
  }

  /** The stored messages by increasing id. */
  list(): DisplayMessage[] {
    this.purgeExpired();
    return [...this.messages.values()].sort((a, b) => a.id - b.id);
  }

  /** Number of stored messages (`DisplayMessageCtrlr.DisplayMessages`). */
  get size(): number {
    this.purgeExpired();
    return this.messages.size;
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
    for (const message of [...this.messages.values()]) {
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
      this.messages.set(message.id, structuredClone(message));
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
    if (this.expiryTimer !== undefined) {
      this.clock.clearTimeout(this.expiryTimer);
      this.expiryTimer = undefined;
    }
  }

  /** O01.FR.07, O02.FR.07: drop every message whose `endDateTime` passed. */
  private purgeExpired(): void {
    const now = this.clock.now();
    for (const message of [...this.messages.values()]) {
      const end = timeOf(message.endDateTime);
      if (end !== undefined && end <= now) this.remove(message, "expired");
    }
  }

  private remove(
    message: DisplayMessage,
    cause: "cleared" | "expired" | "transactionEnded" | "displaced",
  ): void {
    this.messages.delete(message.id);
    this.emit({ kind: "removed", message, cause });
  }

  /** One timer, at the earliest `endDateTime`, so a message goes on time. */
  private armExpiry(): void {
    if (this.expiryTimer !== undefined) {
      this.clock.clearTimeout(this.expiryTimer);
      this.expiryTimer = undefined;
    }
    if (this.disposed) return;
    let earliest: number | undefined;
    for (const message of this.messages.values()) {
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
    this.expiryTimer = this.clock.setTimeout(() => {
      this.expiryTimer = undefined;
      this.purgeExpired();
      this.armExpiry();
    }, delay);
    unrefTimerHandle(this.expiryTimer);
  }

  private emit(change: DisplayMessageChange): void {
    for (const listener of [...this.listeners]) listener(change);
  }
}
