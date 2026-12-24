import { describe, expect, it } from "vitest";
import { Logger, LogLevel } from "../../../shared/Logger";
import { OCPPStatus } from "../../types/OcppTypes";
import { Connector } from "../Connector";
import { reduceConnectorRecord, type ConnectorWrite } from "../ConnectorRecord";
import { shownStatusOf } from "../connectorFacts";
import { parseStoredFacts } from "../storedConnectorFacts";
import type { Transaction } from "../Transaction";

const newConnector = (): Connector =>
  new Connector(1, new Logger(LogLevel.ERROR));
const STATUSES = Object.values(OCPPStatus);
const transaction = (): Transaction => ({
  id: 7,
  connectorId: 1,
  tagId: "TAG",
  meterStart: 0,
  meterStop: null,
  startTime: new Date("2026-01-01T00:00:00Z"),
  stopTime: null,
  meterSent: false,
});
/** What may happen to a connector after the restart. */
const NEXT: readonly ConnectorWrite[] = [
  { kind: "cable", plugged: false },
  { kind: "cable", plugged: true, unshown: true },
  { kind: "availability", availability: "Inoperative" },
  { kind: "availability", availability: "Operative" },
  { kind: "transaction.set", transaction: null },
  { kind: "report" },
  ...STATUSES.map(
    (status) => ({ kind: "status", status, report: true }) as const,
  ),
];

describe("a connector's runtime snapshot", () => {
  it("restores the same from the facts as it did from the status", () => {
    for (const availability of ["Operative", "Inoperative"] as const) {
      for (const plugged of [true, false]) {
        for (const open of [true, false]) {
          for (const status of STATUSES) {
            const before = newConnector();
            before.availability = availability;
            if (plugged) before.markEvPluggedIn();
            if (open) before.transaction = transaction();
            before.status = status;
            const snapshot = JSON.parse(
              JSON.stringify(before.snapshotRuntime()),
            ) as ReturnType<typeof before.snapshotRuntime>;
            if (open) snapshot.transaction = transaction();

            const byFacts = newConnector();
            byFacts.restoreRuntimeSnapshot(snapshot);
            const byStatus = newConnector();
            byStatus.restoreRuntimeSnapshot({ ...snapshot, facts: undefined });

            const at = [availability, plugged, open, status];
            expect([...at, byFacts.status]).toEqual([...at, status]);
            expect([...at, byStatus.status]).toEqual([...at, status]);
            expect([...at, byFacts.evConnection]).toEqual([
              ...at,
              byStatus.evConnection,
            ]);
            for (const write of NEXT) {
              const next = [byFacts, byStatus].map((connector) =>
                shownStatusOf(reduceConnectorRecord(connector.record, write)),
              );
              expect([...at, write, next[0]]).toEqual([...at, write, next[1]]);
            }
          }
        }
      }
    }
  });

  it("has a session after the restore only when the transaction is open", () => {
    const stopped = {
      ...transaction(),
      stopTime: new Date("2026-01-01T01:00:00Z"),
    };
    for (const availability of ["Operative", "Inoperative"] as const) {
      for (const plugged of [true, false]) {
        for (const status of STATUSES) {
          for (const [open, stored] of [
            [true, stopped],
            [true, null],
            [false, transaction()],
          ] as const) {
            const before = newConnector();
            before.availability = availability;
            if (plugged) before.markEvPluggedIn();
            if (open) before.transaction = transaction();
            before.status = status;
            // No status write after it: the facts still have the session.
            if (stored === stopped) before.transaction = stopped;
            const snapshot = {
              ...before.snapshotRuntime(),
              transaction: stored,
            };
            expect(snapshot.facts.inSession).toBe(open);

            const byFacts = newConnector();
            byFacts.restoreRuntimeSnapshot(snapshot);
            const byStatus = newConnector();
            byStatus.restoreRuntimeSnapshot({ ...snapshot, facts: undefined });

            const at = [availability, plugged, status, stored?.stopTime];
            const { facts } = byFacts.record;
            expect([...at, facts.inSession]).toEqual([
              ...at,
              byFacts.hasRunningTransaction,
            ]);
            expect([...at, byFacts.status]).toEqual([...at, status]);
            expect([...at, facts]).toEqual([...at, byStatus.record.facts]);
          }
        }
      }
    }
  });

  it("reads stored facts back only when they are whole", () => {
    const { facts } = newConnector().snapshotRuntime();
    expect(parseStoredFacts(JSON.parse(JSON.stringify(facts)))).toEqual(facts);
    const { occupied: _occupied, ...partial } = facts;
    for (const bad of [
      null,
      "Available",
      partial,
      { ...facts, reserved: "yes" },
      { ...facts, energyTransfer: "flowing" },
    ]) {
      expect(parseStoredFacts(bad)).toBeNull();
    }
  });
});
