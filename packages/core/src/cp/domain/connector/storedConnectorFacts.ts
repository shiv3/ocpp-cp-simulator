import {
  initialConnectorFacts,
  type ConnectorFacts,
} from "../../../station-kernel/document";

/**
 * The facts of a connector that survive a restart. The cable has a field of
 * its own in the snapshot; whether the EV is ready and the holds on the energy
 * do not survive.
 */
export type StoredConnectorFacts = Omit<
  ConnectorFacts,
  "cable" | "evReady" | "energyOfferSuspended" | "energyHeld"
>;

export function storedFactsOf({
  cable: _cable,
  evReady: _evReady,
  energyOfferSuspended: _energyOfferSuspended,
  energyHeld: _energyHeld,
  ...stored
}: ConnectorFacts): StoredConnectorFacts {
  return stored;
}

const ENERGY = new Set<unknown>([
  "idle",
  "charging",
  "suspendedEV",
  "suspendedEVSE",
]);

/** `value` read back from storage; `null` when it is not what this build
 *  stores, so that the status beside it decides. */
export function parseStoredFacts(value: unknown): StoredConnectorFacts | null {
  if (!value || typeof value !== "object") return null;
  const read = value as Record<string, unknown>;
  const initial = storedFactsOf(initialConnectorFacts());
  const stored = { ...initial } as Record<string, unknown>;
  for (const [key, like] of Object.entries(initial)) {
    const ok =
      key === "energyTransfer"
        ? ENERGY.has(read[key])
        : typeof read[key] === typeof like;
    if (!ok) return null;
    stored[key] = read[key];
  }
  return stored as unknown as StoredConnectorFacts;
}
