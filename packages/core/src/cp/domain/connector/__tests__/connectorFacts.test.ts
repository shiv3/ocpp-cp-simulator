import { describe, expect, it } from "vitest";
import { project16Status } from "../../../../station-kernel/projections";
import { OCPPStatus } from "../../types/OcppTypes";
import { connectorViewOf } from "../connectorFacts";
import {
  initialConnectorRecord,
  reduceConnectorRecord,
  type ConnectorRecord,
  type ConnectorWrite,
} from "../ConnectorRecord";
import type { TransactionRecord } from "../TransactionRecord";

const run = (writes: readonly ConnectorWrite[]): ConnectorRecord =>
  writes.reduce(reduceConnectorRecord, initialConnectorRecord());
const projected = (record: ConnectorRecord): string =>
  project16Status(connectorViewOf(record));
const status = (to: OCPPStatus): ConnectorWrite => ({
  kind: "status",
  status: to,
  scope: "full",
});
const transaction: TransactionRecord = {
  id: 1,
  connectorId: 1,
  tagId: "TAG",
  meterStart: 0,
  meterStop: null,
  startTime: "2026-01-01T00:00:00.000Z",
  stopTime: null,
  meterSent: false,
};
const STATUSES = Object.values(OCPPStatus);

describe("the facts beside a connector's status", () => {
  it("agree on a connector that has just been made", () => {
    expect(projected(run([]))).toBe(run([]).status);
  });

  it("follow every status written after every other, without a session", () => {
    for (const availability of ["Operative", "Inoperative"] as const) {
      for (const from of STATUSES) {
        for (const to of STATUSES) {
          const record = run([
            { kind: "availability", availability },
            status(from),
            status(to),
          ]);
          expect([availability, from, to, projected(record)]).toEqual([
            availability,
            from,
            to,
            to,
          ]);
        }
      }
    }
  });

  it("follow a session from its start to its end", () => {
    const writes: ConnectorWrite[] = [
      status(OCPPStatus.Available),
      status(OCPPStatus.Preparing),
      { kind: "transaction.set", transaction },
      status(OCPPStatus.Charging),
      status(OCPPStatus.SuspendedEV),
      status(OCPPStatus.SuspendedEVSE),
      status(OCPPStatus.Charging),
      {
        kind: "transaction.patch",
        patch: { stopTime: "2026-01-01T01:00:00.000Z" },
      },
      status(OCPPStatus.Finishing),
      { kind: "transaction.set", transaction: null },
      status(OCPPStatus.Available),
    ];
    const last = writes.map((_, i) => run(writes.slice(0, i + 1)));
    // The end of the transaction reaches the facts first; the status follows.
    expect(last.map((r) => [String(r.status), projected(r)])).toEqual([
      ["Available", "Available"],
      ["Preparing", "Preparing"],
      ["Preparing", "Preparing"],
      ["Charging", "Charging"],
      ["SuspendedEV", "SuspendedEV"],
      ["SuspendedEVSE", "SuspendedEVSE"],
      ["Charging", "Charging"],
      ["Charging", "Finishing"],
      ["Finishing", "Finishing"],
      ["Finishing", "Finishing"],
      ["Available", "Available"],
    ]);
  });

  it("keep the cable through every status, and follow the status with it in", () => {
    for (const to of STATUSES) {
      const record = run([{ kind: "cable", plugged: true }, status(to)]);
      expect(record.facts.cable).toBe("plugged");
      expect(projected(record)).toBe(to);
    }
  });

  it("suspend the energy offer for as long as the status is SuspendedEV", () => {
    for (const to of STATUSES) {
      const record = run([
        { kind: "energyOffer", suspended: true },
        status(to),
      ]);
      expect([to, record.facts.energyOfferSuspended]).toEqual([
        to,
        to === OCPPStatus.SuspendedEV,
      ]);
    }
  });

  it("follow every status written after every other during an open session", () => {
    for (const availability of ["Operative", "Inoperative"] as const) {
      for (const plugged of [true, false]) {
        for (const from of STATUSES) {
          for (const to of STATUSES) {
            const record = run([
              { kind: "availability", availability },
              { kind: "cable", plugged },
              { kind: "transaction.set", transaction },
              status(from),
              status(to),
            ]);
            expect([
              availability,
              plugged,
              from,
              to,
              projected(record),
            ]).toEqual([availability, plugged, from, to, to]);
            expect(record.facts.inSession).toBe(true);
          }
        }
      }
    }
  });

  it("show a session again when it, or the next one, says something", () => {
    const hidden: ConnectorWrite[] = [
      { kind: "transaction.set", transaction },
      status(OCPPStatus.Available),
    ];
    expect(run(hidden).facts.sessionHidden).toBe(true);
    expect(
      run([...hidden, status(OCPPStatus.Charging)]).facts.sessionHidden,
    ).toBe(false);
    expect(
      run([...hidden, { kind: "transaction.set", transaction: null }]).facts
        .sessionHidden,
    ).toBe(false);
  });

  it("follow a restored snapshot", () => {
    for (const s of STATUSES) {
      for (const plugged of [true, false]) {
        const record = run([
          {
            kind: "restore",
            status: s,
            availability: "Operative",
            scheduledAvailability: null,
            transaction: null,
            ev: { plugged, ready: true },
          },
        ]);
        expect(projected(record)).toBe(s);
        expect(record.facts.cable).toBe(plugged ? "plugged" : "unplugged");
      }
    }
  });
});
