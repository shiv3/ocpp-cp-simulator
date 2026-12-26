import { BehaviorStopped, describe } from "./scope";

/**
 * Work a behavior starts and does not await ends with the handler that started
 * it: its waits are dropped when the handler's scope ends (see `Scope`), so
 * the usual way to leave work running cannot reject into the void. What is
 * left is a rejection nobody handles: the stop of a wait while another run of
 * the behavior was still going, or an error the behavior's own un-awaited
 * promise throws. A process that fails on every unhandled rejection would
 * take every station in it down for that, so the CLI hands such a rejection
 * to {@link containBehaviorRejection} first. Only what is recognised as a
 * behavior's is contained; anything else keeps failing the process.
 */

/** A piece of the file path that a behavior's code shows in a stack trace. */
const sources = new Set<string>();

/** Errors whose stack names `marker` are the behaviors' own (their code threw). */
export function registerBehaviorSource(marker: string): void {
  sources.add(marker);
}

interface Station {
  warn(message: string): void;
  hasBehaviors(): boolean;
}
const stations = new Set<Station>();

/** A station that runs behaviors; returns how to stop telling it. */
export function trackBehaviorStation(station: Station): () => void {
  stations.add(station);
  return () => stations.delete(station);
}

/**
 * Report the rejection on the station it belongs to and say it was contained,
 * or return false: it is not a behavior's and the caller decides. A stopped
 * wait names its own station; an error the behavior's code threw cannot be
 * traced to one, so every station that runs behaviors says so.
 */
export function containBehaviorRejection(reason: unknown): boolean {
  if (typeof reason === "object" && reason !== null) {
    // Two listeners may ask about the same rejection: tell the station once.
    if (told.has(reason)) return true;
    const contained = contain(reason);
    if (contained) told.add(reason);
    return contained;
  }
  return false;
}

const told = new WeakSet<object>();

function contain(reason: object): boolean {
  if (reason instanceof BehaviorStopped) {
    reason.report?.(
      "work that was not awaited was cancelled with its handler; it ended with the handler (send follow-up messages from on.callReceived)",
    );
    return true;
  }
  if (!(reason instanceof Error) || typeof reason.stack !== "string") {
    return false;
  }
  const stack = reason.stack;
  if (![...sources].some((marker) => stack.includes(marker))) return false;
  for (const station of stations) {
    if (station.hasBehaviors()) {
      station.warn(
        `A behavior's work that was not awaited failed and was dropped: ${describe(reason)}. Await it inside the handler, or catch the error`,
      );
    }
  }
  return true;
}
