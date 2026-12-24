import { describe, expect, it } from "vitest";
import { OCPPStatus } from "../../types/OcppTypes";
import { shownStatusOf, statusChangeOf } from "../connectorFacts";
import {
  initialConnectorRecord,
  reduceConnectorRecord,
  type ConnectorChange,
  type ConnectorRecord,
  type ConnectorWrite,
} from "../ConnectorRecord";
import type { TransactionRecord } from "../TransactionRecord";

const run = (writes: readonly ConnectorWrite[]): ConnectorRecord =>
  writes.reduce(reduceConnectorRecord, initialConnectorRecord());
const shown = (record: ConnectorRecord): string => shownStatusOf(record);
const status = (to: OCPPStatus): ConnectorWrite => ({
  kind: "status",
  status: to,
  report: true,
});
const transaction: TransactionRecord = {
  id: 1,
  sessionId: "session-1",
  connectorId: 1,
  tagId: "TAG",
  meterStart: 0,
  meterStop: null,
  startTime: "2026-01-01T00:00:00.000Z",
  stopTime: null,
  meterSent: false,
};
const STATUSES = Object.values(OCPPStatus);

describe("the status a connector shows", () => {
  it("is Unavailable on a connector that has just been made", () => {
    expect(shown(run([]))).toBe("Unavailable");
  });

  it("is the one written, after every other, without a session", () => {
    for (const availability of ["Operative", "Inoperative"] as const) {
      for (const from of STATUSES) {
        for (const to of STATUSES) {
          const record = run([
            { kind: "availability", availability },
            status(from),
            status(to),
          ]);
          expect([availability, from, to, shown(record)]).toEqual([
            availability,
            from,
            to,
            to,
          ]);
        }
      }
    }
  });

  it("follows a session from its start to its end", () => {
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
    // The end of the transaction reaches the connector with the status.
    expect(last.map(shown)).toEqual([
      "Available",
      "Preparing",
      "Preparing",
      "Charging",
      "SuspendedEV",
      "SuspendedEVSE",
      "Charging",
      "Charging",
      "Finishing",
      "Finishing",
      "Available",
    ]);
  });

  it("leaves the cable as it is, and is the one written with it in", () => {
    for (const to of STATUSES) {
      const record = run([{ kind: "cable", plugged: true }, status(to)]);
      expect(record.facts.cable).toBe("plugged");
      expect(shown(record)).toBe(to);
    }
  });

  it("suspends the energy offer for as long as the status is SuspendedEV", () => {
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

  it("is the one written, after every other, during an open session", () => {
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
            expect([availability, plugged, from, to, shown(record)]).toEqual([
              availability,
              plugged,
              from,
              to,
              to,
            ]);
            expect(record.facts.inSession).toBe(true);
          }
        }
      }
    }
  });

  it("is the same through every write that is not a status", () => {
    const others: ConnectorWrite[] = [
      { kind: "availability", availability: "Inoperative" },
      { kind: "availability", availability: "Operative" },
      { kind: "transaction.set", transaction },
      { kind: "transaction.set", transaction: null },
      {
        kind: "transaction.patch",
        patch: { stopTime: "2026-01-01T01:00:00.000Z" },
      },
      { kind: "cable", plugged: true, unshown: true },
      { kind: "evReady", ready: false },
      { kind: "energyOffer", suspended: true },
      { kind: "energyHold", held: true },
    ];
    for (const to of STATUSES) {
      for (const first of others) {
        for (const second of others) {
          for (const third of others) {
            const record = run([status(to), first, second, third]);
            expect([to, first, second, third, shown(record)]).toEqual([
              to,
              first,
              second,
              third,
              to,
            ]);
          }
        }
      }
    }
  });

  it("is Unavailable while withdrawn, and the same as before once offered", () => {
    const open: ConnectorWrite = { kind: "transaction.set", transaction };
    for (const availability of ["Operative", "Inoperative"] as const) {
      for (const plugged of [true, false]) {
        for (const session of [[], [open]]) {
          for (const to of STATUSES) {
            if (to === OCPPStatus.Unavailable) continue;
            const before = run([
              { kind: "availability", availability },
              { kind: "cable", plugged },
              ...session,
              status(to),
            ]);
            const withdrawn = reduceConnectorRecord(before, {
              kind: "withdraw",
              report: true,
            });
            expect(shown(withdrawn)).toBe("Unavailable");
            const offered = reduceConnectorRecord(withdrawn, {
              kind: "offer",
              report: true,
            });
            expect(shown(offered)).toBe(to);
          }
        }
      }
    }
  });

  it("changes with the cable in one step", () => {
    const step = (...changes: ConnectorChange[]): ConnectorWrite => ({
      kind: "step",
      changes,
    });
    const plugIn = step(
      { kind: "cable", plugged: true },
      { kind: "status", status: OCPPStatus.Preparing, report: true },
    );
    const plugged = run([status(OCPPStatus.Available), plugIn]);
    expect(shown(plugged)).toBe("Preparing");
    expect(plugged.facts).toMatchObject({
      cable: "plugged",
      freedWithCable: false,
    });
    const left = reduceConnectorRecord(
      plugged,
      step(
        { kind: "cable", plugged: false },
        { kind: "status", status: OCPPStatus.Available, report: true },
      ),
    );
    expect(shown(left)).toBe("Available");
    expect(left.facts).toMatchObject({ cable: "unplugged", occupied: false });
  });

  it("shows a session again with the next status that does not deny it", () => {
    const hidden: ConnectorWrite[] = [
      { kind: "transaction.set", transaction },
      status(OCPPStatus.Available),
    ];
    expect(run(hidden).facts.sessionHidden).toBe(true);
    expect(
      run([...hidden, status(OCPPStatus.Charging)]).facts.sessionHidden,
    ).toBe(false);
    // Opened on a free connector, it shows with the status that follows.
    const opened: ConnectorWrite[] = [
      status(OCPPStatus.Available),
      { kind: "transaction.set", transaction },
    ];
    expect(run(opened).facts.sessionHidden).toBe(true);
    expect(
      run([...opened, status(OCPPStatus.Preparing)]).facts.sessionHidden,
    ).toBe(false);
  });

  it("follows a snapshot restored by its status", () => {
    for (const s of STATUSES) {
      for (const plugged of [true, false]) {
        const record = run([
          {
            kind: "restore",
            shown: s,
            availability: "Operative",
            scheduledAvailability: null,
            transaction: null,
            ev: { plugged, ready: true },
          },
        ]);
        expect(shown(record)).toBe(s);
        expect(record.facts.cable).toBe(plugged ? "plugged" : "unplugged");
      }
    }
  });

  it("is SuspendedEVSE when Charging is written while the energy is held", () => {
    const held = run([
      status(OCPPStatus.Preparing),
      { kind: "transaction.set", transaction },
      { kind: "energyHold", held: true },
    ]);
    const charging = status(OCPPStatus.Charging) as ConnectorChange;
    const suspended = reduceConnectorRecord(held, charging);
    expect(shown(suspended)).toBe("SuspendedEVSE");
    expect(statusChangeOf(held, charging, suspended)).toEqual({
      status: OCPPStatus.SuspendedEVSE,
      previousStatus: OCPPStatus.Preparing,
    });
    // Asked again there is nothing to say; a status of its own is said again.
    const again = reduceConnectorRecord(suspended, charging);
    expect(statusChangeOf(suspended, charging, again)).toBeNull();
    const same = status(OCPPStatus.SuspendedEVSE) as ConnectorChange;
    expect(statusChangeOf(suspended, same, suspended)).toEqual({
      status: OCPPStatus.SuspendedEVSE,
      previousStatus: OCPPStatus.SuspendedEVSE,
    });
  });
});
