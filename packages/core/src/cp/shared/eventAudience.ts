import type { EventEmitter2, ListenerFn } from "eventemitter2";

/**
 * Who listens to the events of a wildcard emitter, looked up once per event
 * name. The emitter walks its listener tree for every `emit`, also when nobody
 * listens, which most events of a station run into.
 *
 * What is remembered holds until the listeners change: the owner of the
 * emitter calls {@link changed} at every `on`, `once` and `off`. The emitter
 * itself removes only a `once` listener, when it calls it, so an event that has
 * one is looked up every time.
 */
export class EventAudience {
  private readonly known = new Map<string, Audience>();

  constructor(private readonly emitter: EventEmitter2) {}

  /** Forget what was looked up: a listener came or went. */
  changed(): void {
    this.known.clear();
  }

  /** The listeners of `event`, those of a wildcard included. */
  of(event: string): readonly ListenerFn[] {
    return this.audienceOf(event).listeners;
  }

  /** Whether an `emit` of `event` would reach anybody. */
  hears(event: string): boolean {
    return this.audienceOf(event).heard;
  }

  private audienceOf(event: string): Audience {
    return this.known.get(event) ?? this.lookUp(event);
  }

  private lookUp(event: string): Audience {
    const listeners = this.emitter.listeners(event);
    const heard =
      listeners.length > 0 || this.emitter.listenersAny().length > 0;
    const audience = { listeners, heard };
    if (!listeners.some(isOnce)) this.known.set(event, audience);
    return audience;
  }
}

interface Audience {
  readonly listeners: readonly ListenerFn[];
  /** By them, or by a listener of every event (`onAny`). */
  readonly heard: boolean;
}

/** The emitter marks the wrapper of a `once` listener with the original. */
const isOnce = (listener: ListenerFn): boolean =>
  (listener as { _origin?: unknown })._origin !== undefined;
