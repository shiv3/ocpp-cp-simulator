/**
 * Type-safe EventEmitter for ChargePoint events
 * Based on EventEmitter2 with additional type safety
 */

import EventEmitter2, { type ListenerFn } from "eventemitter2";
import { EventAudience } from "./eventAudience";

export type EventListener<T = unknown> = (data: T) => void;

/**
 * Event name → payload map. `object` rather than an index signature so that
 * the `interface` event maps (`ChargePointEvents`, …) satisfy it: interfaces
 * get no implicit index signature.
 */
export type EventMap = object;

/**
 * Type-safe wrapper around EventEmitter2
 * Provides the same API as before but with EventEmitter2's additional features:
 * - Wildcard support: emitter.on('event.*', listener)
 * - onAny: Listen to all events
 * - Better performance with many listeners
 */
export class EventEmitter<T extends EventMap> {
  private emitter: EventEmitter2;
  private readonly audience: EventAudience;

  /**
   * Each subscribed listener runs inside its own try/catch, so one throwing
   * listener is logged and the later listeners of the same event still run
   * (EventEmitter2 calls them in a plain loop: the first throw would end it).
   * One wrapper per listener function, so `off` with the original finds it.
   */
  private readonly guarded = new WeakMap<ListenerFn, ListenerFn>();
  private readonly guardedAny = new WeakMap<
    (event: string | string[], data: unknown) => void,
    (event: string | string[], data: unknown) => void
  >();

  private guard(listener: ListenerFn): ListenerFn {
    let wrapped = this.guarded.get(listener);
    if (!wrapped) {
      wrapped = function (this: unknown, ...args: unknown[]) {
        try {
          return listener.apply(this, args);
        } catch (error) {
          console.error(
            `Error in event listener for "${String((this as { event?: unknown } | undefined)?.event)}":`,
            error,
          );
          return undefined;
        }
      };
      this.guarded.set(listener, wrapped);
    }
    return wrapped;
  }

  private guardAny(
    listener: (event: string | string[], data: unknown) => void,
  ): (event: string | string[], data: unknown) => void {
    let wrapped = this.guardedAny.get(listener);
    if (!wrapped) {
      wrapped = (event, data) => {
        try {
          listener(event, data);
        } catch (error) {
          console.error(
            `Error in event listener for "${String(event)}":`,
            error,
          );
        }
      };
      this.guardedAny.set(listener, wrapped);
    }
    return wrapped;
  }

  constructor() {
    this.emitter = new EventEmitter2({
      wildcard: true,
      delimiter: ".",
      maxListeners: 50,
      // Prevent memory leaks by warning
      verboseMemoryLeak: true,
    });
    this.audience = new EventAudience(this.emitter);
  }

  private aroundListenerChange: (change: () => void) => void = (change) =>
    change();

  /**
   * Run every later change of the listeners through `around`, for an owner
   * that has to know whether an event is heard at all ({@link isHeard}).
   */
  watchListeners(around: (change: () => void) => void): void {
    this.aroundListenerChange = around;
  }

  /** Every change of the listeners goes through here. */
  private changeListeners(change: () => void): void {
    this.aroundListenerChange(() => {
      change();
      this.audience.changed();
    });
  }

  /** Whether an `emit` of `event` would reach anybody. */
  isHeard<K extends keyof T>(event: K): boolean {
    return this.audience.hears(event as string);
  }

  /**
   * Subscribe to an event
   * Supports wildcards: on('connector.*', listener)
   * @returns Unsubscribe function
   */
  on<K extends keyof T>(event: K, listener: EventListener<T[K]>): () => void;
  on(event: string, listener: EventListener<unknown>): () => void;
  on(event: string | keyof T, listener: ListenerFn): () => void {
    const guarded = this.guard(listener);
    this.changeListeners(() => this.emitter.on(event as string, guarded));

    // Return unsubscribe function
    return () => {
      this.changeListeners(() => this.emitter.off(event as string, guarded));
    };
  }

  /**
   * Subscribe to an event (one-time only)
   * Supports wildcards: once('connector.*', listener)
   */
  once<K extends keyof T>(event: K, listener: EventListener<T[K]>): () => void;
  once(event: string, listener: EventListener<unknown>): () => void;
  once(event: string | keyof T, listener: ListenerFn): () => void {
    const guarded = this.guard(listener);
    this.changeListeners(() => this.emitter.once(event as string, guarded));

    // Return unsubscribe function
    return () => {
      this.changeListeners(() => this.emitter.off(event as string, guarded));
    };
  }

  /**
   * Emit an event to all listeners
   */
  emit<K extends keyof T>(event: K, data: T[K]): void {
    // An `error` nobody listens to is not lost: the emitter throws it.
    if (event !== "error" && !this.isHeard(event)) return;
    try {
      this.emitter.emit(event as string, data);
    } catch (error) {
      console.error(`Error in event listener for "${String(event)}":`, error);
    }
  }

  /**
   * Remove a specific listener
   */
  off<K extends keyof T>(event: K, listener: EventListener<T[K]>): void;
  off(event: string, listener: EventListener<unknown>): void;
  off(event: string | keyof T, listener: ListenerFn): void {
    this.changeListeners(() =>
      this.emitter.off(event as string, this.guarded.get(listener) ?? listener),
    );
  }

  /**
   * Remove all listeners for a specific event
   */
  removeAllListeners<K extends keyof T>(event?: K): void {
    this.changeListeners(() => {
      if (event) {
        this.emitter.removeAllListeners(event as string);
      } else {
        this.emitter.removeAllListeners();
      }
    });
  }

  /**
   * Get the number of listeners for an event
   */
  listenerCount<K extends keyof T>(event: K): number {
    return this.emitter.listenerCount(event as string);
  }

  /**
   * Check if there are any listeners for an event
   */
  hasListeners<K extends keyof T>(event: K): boolean {
    return this.listenerCount(event) > 0;
  }

  /**
   * Listen to all events (EventEmitter2 feature)
   * @param listener Callback that receives (event, data)
   * @returns Unsubscribe function
   */
  onAny(
    listener: (event: string | string[], data: unknown) => void,
  ): () => void {
    const guarded = this.guardAny(listener);
    this.changeListeners(() => this.emitter.onAny(guarded));
    return () => {
      this.changeListeners(() => this.emitter.offAny(guarded));
    };
  }

  /**
   * Remove a listener from all events
   */
  offAny(listener: (event: string | string[], data: unknown) => void): void {
    this.changeListeners(() =>
      this.emitter.offAny(this.guardedAny.get(listener) ?? listener),
    );
  }

  /**
   * Wait for an event (Promise-based)
   * @param event Event name (supports wildcards)
   * @param timeout Optional timeout in milliseconds
   * @returns Promise that resolves with the event data
   */
  async waitFor<K extends keyof T>(event: K, timeout?: number): Promise<T[K]>;
  async waitFor(event: string, timeout?: number): Promise<unknown>;
  async waitFor(event: string | keyof T, timeout?: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = timeout
        ? setTimeout(() => {
            this.emitter.off(event as string, handler);
            reject(new Error(`Timeout waiting for event: ${String(event)}`));
          }, timeout)
        : null;

      const handler = (data: unknown) => {
        if (timer) clearTimeout(timer);
        resolve(data);
      };

      this.emitter.once(event as string, handler);
      this.audience.changed();
    });
  }
}
