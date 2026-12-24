import type { ConnectorFacts } from "./document";

/**
 * Whether what is true at a connector takes its EVSE: an EVSE serves one
 * connector at a time (OCPP 2.0.1 Part 1 §3.1, E01.FR.14). A connector that
 * was given back with its cable still in does not take it, nor does a
 * reservation or a start that waits for its authorization.
 */
export const takesEvse = (facts: ConnectorFacts): boolean =>
  facts.inSession ||
  facts.energyTransfer !== "idle" ||
  facts.occupied ||
  facts.finishing ||
  (facts.cable === "plugged" && !facts.freedWithCable);
