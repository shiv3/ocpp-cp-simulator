import { describe, expect, it } from "vitest";
import { Connector } from "../Connector";
import { evConnectionOf, startChargingStateOf } from "../EvConnection";
import { Logger, LogLevel } from "../../../shared/Logger";
import { OCPPStatus } from "../../types/OcppTypes";
import type { Transaction } from "../Transaction";

/**
 * #453 — the connector's EV and cable state: three observable states, a
 * transaction implies an EV on the cable, a restart brings the stored cable
 * back (or infers it from what an older snapshot proves) and invents no
 * transition.
 */

function transaction(stopTime: Date | null = null): Transaction {
  return {
    id: 9,
    connectorId: 1,
    tagId: "TAG-453",
    meterStart: 0,
    meterStop: null,
    startTime: new Date("2026-11-09T00:00:00.000Z"),
    stopTime,
    meterSent: false,
  };
}

const newConnector = (): Connector =>
  new Connector(1, new Logger(LogLevel.ERROR));

function snapshot(status: OCPPStatus, tx: Transaction | null) {
  return {
    status,
    availability: "Operative" as never,
    scheduledAvailability: null,
    transaction: tx,
    meterValueWh: 0,
    socPercent: null,
    lastAutoStartedScenarioKey: null,
  };
}

describe("Connector EV connection (#453)", () => {
  it("evConnectionOf names the three states", () => {
    expect(evConnectionOf(false, true)).toBe("disconnected");
    expect(evConnectionOf(false, false)).toBe("disconnected");
    expect(evConnectionOf(true, true)).toBe("connected-ready");
    expect(evConnectionOf(true, false)).toBe("connected-not-ready");
  });

  // #846: ChargingStateEnumType `Idle` is "no connection between EV and EVSE".
  it("startChargingStateOf: no cable is Idle, a cable in is Charging", () => {
    expect(startChargingStateOf("disconnected")).toBe("Idle");
    expect(startChargingStateOf("connected-ready")).toBe("Charging");
  });

  // #871: SuspendedEV is "the EVSE is offering energy but the EV is not
  // taking any" (1.6 §4.9 B4; ChargingStateEnumType).
  it("startChargingStateOf: a not-ready EV is SuspendedEV", () => {
    expect(startChargingStateOf("connected-not-ready")).toBe("SuspendedEV");
  });

  it("starts disconnected, plugs in ready, unplugs and resets readiness", () => {
    const connector = newConnector();
    expect(connector.evConnection).toBe("disconnected");
    connector.markEvPluggedIn();
    expect(connector.evConnection).toBe("connected-ready");
    connector.markEvReady(false);
    expect(connector.evConnection).toBe("connected-not-ready");
    connector.markEvUnplugged();
    expect(connector.evConnection).toBe("disconnected");
    connector.markEvPluggedIn();
    expect(connector.evConnection).toBe("connected-ready");
  });

  it("a transaction implies a plugged-in, ready EV", () => {
    const connector = newConnector();
    connector.beginTransaction(transaction());
    expect(connector.evConnection).toBe("connected-ready");
  });

  it("a restart infers the cable from a running transaction or a cable-only status", () => {
    const running = newConnector();
    running.restoreRuntimeSnapshot(
      snapshot(OCPPStatus.Charging, transaction()),
    );
    expect(running.evConnection).toBe("connected-ready");

    const suspended = newConnector();
    suspended.restoreRuntimeSnapshot(
      snapshot(OCPPStatus.SuspendedEV, transaction()),
    );
    expect(suspended.evConnection).toBe("connected-not-ready");

    const preparing = newConnector();
    preparing.restoreRuntimeSnapshot(snapshot(OCPPStatus.Preparing, null));
    expect(preparing.evConnection).toBe("connected-ready");
  });

  it("a restart invents no cable for an idle or unavailable connector", () => {
    for (const status of [
      OCPPStatus.Available,
      OCPPStatus.Unavailable,
      OCPPStatus.Faulted,
      OCPPStatus.Reserved,
    ]) {
      const connector = newConnector();
      connector.restoreRuntimeSnapshot(snapshot(status, null));
      expect(connector.evConnection).toBe("disconnected");
    }
    const ended = newConnector();
    ended.restoreRuntimeSnapshot(
      snapshot(OCPPStatus.Available, transaction(new Date())),
    );
    expect(ended.evConnection).toBe("disconnected");
  });

  it("a restart brings the stored cable back without an event", () => {
    for (const status of [
      OCPPStatus.Available,
      OCPPStatus.Unavailable,
      OCPPStatus.Faulted,
      OCPPStatus.Reserved,
    ]) {
      const before = newConnector();
      before.markEvPluggedIn();
      const connector = newConnector();
      let events = 0;
      connector.events.on("cableChange", () => events++);
      connector.events.on("statusChange", () => events++);
      // Without facts, as schema v34 stored it: the status decides.
      connector.restoreRuntimeSnapshot({
        ...before.snapshotRuntime(),
        facts: undefined,
        status,
      });
      expect(connector.evConnection).toBe("connected-ready");
      expect(connector.status).toBe(status);
      expect(events).toBe(0);
    }
  });

  it("a stored empty Preparing connector stays without a cable; one that charged has one", () => {
    const restored = (status: OCPPStatus) => {
      const connector = newConnector();
      connector.restoreRuntimeSnapshot({
        ...snapshot(status, null),
        cablePlugged: false,
      });
      return connector.evConnection;
    };
    expect(restored(OCPPStatus.Preparing)).toBe("disconnected");
    expect(restored(OCPPStatus.Finishing)).toBe("connected-ready");
    expect(restored(OCPPStatus.Charging)).toBe("connected-ready");
  });

  it("announces a cable change once", () => {
    const connector = newConnector();
    const seen: boolean[] = [];
    connector.events.on("cableChange", ({ plugged }) => seen.push(plugged));
    connector.markEvPluggedIn();
    connector.beginTransaction(transaction());
    connector.markEvUnplugged();
    connector.markEvUnplugged();
    expect(seen).toEqual([true, false]);
  });

  it("keeps ev_ready(false) recorded before the start (#846)", () => {
    const connector = newConnector();
    connector.markEvPluggedIn();
    connector.markEvReady(false);
    connector.beginTransaction(transaction());
    expect(connector.evConnection).toBe("connected-not-ready");
  });

  it("a start without a prior plug-in implies a ready EV (#846)", () => {
    const connector = newConnector();
    connector.markEvReady(false);
    connector.beginTransaction(transaction());
    expect(connector.evConnection).toBe("connected-ready");
  });
});
