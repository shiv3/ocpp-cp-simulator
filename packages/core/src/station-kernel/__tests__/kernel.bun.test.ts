import { describe, expect, test } from "bun:test";
import { isAllowedConnectorStatusTransition } from "../../cp/domain/connector/ConnectorTransitions";
import type { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import type { Json, ProtocolAdapter } from "../adapter";
import { project16Status } from "../adapters/status16";
import { adapter16 } from "../adapters/v16";
import { createAdapter201, project201Status } from "../adapters/v201";
import {
  connectorPhaseOf,
  connectorViewOf,
  type ConnectorView,
} from "../connectorMachine";
import { createStationDocument } from "../document";
import { step } from "../kernel";
import { energyTransferOf } from "../sessionMachine";
import { Drive } from "./drive";

const adapter201 = createAdapter201();
const VERSIONS: ReadonlyArray<readonly [string, ProtocolAdapter<Json>]> = [
  ["1.6", adapter16 as unknown as ProtocolAdapter<Json>],
  ["2.0.1", adapter201 as unknown as ProtocolAdapter<Json>],
];

const view = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  operative: true,
  faulted: false,
  cable: "unplugged",
  occupied: false,
  finishing: false,
  session: null,
  blockedBySibling: false,
  ...over,
});

describe("connector status is a projection of facts", () => {
  const cases: Array<[string, ConnectorView, string, string, string]> = [
    ["free", view(), "free", "Available", "Available"],
    ["cable", view({ cable: "plugged" }), "occupied", "Preparing", "Occupied"],
    ["presence", view({ occupied: true }), "occupied", "Preparing", "Occupied"],
    [
      "session not confirmed",
      view({ cable: "plugged", session: { energyTransfer: "idle" } }),
      "inSession",
      "Preparing",
      "Occupied",
    ],
    [
      "charging",
      view({ cable: "plugged", session: { energyTransfer: "charging" } }),
      "inSession",
      "Charging",
      "Occupied",
    ],
    [
      "EV not ready",
      view({ cable: "plugged", session: { energyTransfer: "suspendedEV" } }),
      "inSession",
      "SuspendedEV",
      "Occupied",
    ],
    [
      "after the session",
      view({ cable: "plugged", finishing: true }),
      "finishing",
      "Finishing",
      "Occupied",
    ],
    [
      "inoperative",
      view({ operative: false }),
      "unavailable",
      "Unavailable",
      "Unavailable",
    ],
    [
      "a session outlives an availability change",
      view({ operative: false, session: { energyTransfer: "charging" } }),
      "inSession",
      "Charging",
      "Occupied",
    ],
    [
      "faulted",
      view({ faulted: true, cable: "plugged" }),
      "faulted",
      "Faulted",
      "Faulted",
    ],
    [
      "sibling in use",
      view({ blockedBySibling: true }),
      "blocked",
      "Unavailable",
      "Available",
    ],
  ];
  for (const [name, v, phase, s16, s201] of cases) {
    test(name, () => {
      expect(connectorPhaseOf(v)).toBe(phase as never);
      expect(project16Status(v)).toBe(s16 as never);
      expect(project201Status(v)).toBe(s201 as never);
    });
  }
});

test("the energy path is derived, and the version rule is data", () => {
  const facts = {
    cable: "plugged",
    evReady: true,
    confirmed: false,
    evseSuspended: false,
  } as const;
  expect(energyTransferOf(facts, adapter16.defaultPolicy)).toBe("idle");
  expect(energyTransferOf(facts, adapter201.defaultPolicy)).toBe("charging");
  expect(
    energyTransferOf({ ...facts, confirmed: true }, adapter16.defaultPolicy),
  ).toBe("charging");
  expect(
    energyTransferOf({ ...facts, evReady: false }, adapter201.defaultPolicy),
  ).toBe("suspendedEV");
  expect(
    energyTransferOf(
      { ...facts, evseSuspended: true },
      adapter201.defaultPolicy,
    ),
  ).toBe("suspendedEVSE");
  expect(
    energyTransferOf(
      { ...facts, cable: "unplugged" },
      adapter201.defaultPolicy,
    ),
  ).toBe("idle");
});

describe("one physical script, two versions", () => {
  // Cable first, then the tag; the EV pauses once; the cable leaves last.
  const script = (s: Drive) =>
    s
      .boot()
      .plugIn()
      .start("TAG-1")
      .evReady(false)
      .evReady(true)
      .stop()
      .unplug();

  test("1.6", () => {
    const s = new Drive(adapter16, {
      policy: { autoVacateAfterSession: false },
    });
    script(s);
    expect(s.calls()).toEqual([
      "BootNotification ",
      "StatusNotification 0 Available",
      "StatusNotification 1 Available",
      "StatusNotification 1 Preparing",
      "Authorize ",
      "StartTransaction ",
      "StatusNotification 1 Charging",
      "StatusNotification 1 SuspendedEV",
      "StatusNotification 1 Charging",
      "StopTransaction ",
      "StatusNotification 1 Finishing",
      "StatusNotification 1 Available",
    ]);
  });

  test("2.0.1", () => {
    const s = new Drive(adapter201, {
      policy: { autoVacateAfterSession: false },
    });
    script(s);
    expect(s.calls()).toEqual([
      "BootNotification ",
      "StatusNotification 1/1 Available",
      "StatusNotification 1/1 Occupied",
      "Authorize ",
      "TransactionEvent Started Authorized Charging",
      "TransactionEvent Updated ChargingStateChanged SuspendedEV",
      "TransactionEvent Updated ChargingStateChanged Charging",
      "TransactionEvent Ended StopAuthorized Local",
      "StatusNotification 1/1 Available",
    ]);
  });

  test("every 1.6 status change is in the 1.6 transition table", () => {
    const s = new Drive(adapter16, {
      policy: { autoVacateAfterSession: false },
    });
    script(s);
    const statuses = s.runner.frames
      .filter((f) => f.dir === "CP>" && f.action === "StatusNotification")
      .map((f) => f.payload as { connectorId: number; status: string })
      .filter((p) => p.connectorId === 1)
      .map((p) => p.status as OCPPStatus);
    for (let i = 1; i < statuses.length; i++) {
      expect(
        isAllowedConnectorStatusTransition(statuses[i - 1], statuses[i]),
      ).toBe(true);
    }
  });
});

describe("two connectors on one EVSE", () => {
  test("only one can be in use; each version reports the other its own way", () => {
    for (const [version, adapter] of VERSIONS) {
      const s = new Drive(adapter, { evses: [2] });
      s.boot().plugIn(1, 1).plugIn(1, 2).start("TAG-2", 1, 2);
      const rejected = s.runner.events.filter(
        (e) => e.type === "CommandRejected",
      );
      expect(rejected.map((e) => `${e.command} ${e.reason}`)).toEqual([
        "PlugIn evse-busy",
        "RequestStart evse-busy",
      ]);
      s.unplug(1);
      expect(s.calls()).toEqual(
        version === "1.6"
          ? [
              "BootNotification ",
              "StatusNotification 0 Available",
              "StatusNotification 1 Available",
              "StatusNotification 2 Available",
              "StatusNotification 1 Preparing",
              "StatusNotification 2 Unavailable",
              "StatusNotification 1 Available",
              "StatusNotification 2 Available",
            ]
          : [
              "BootNotification ",
              "StatusNotification 1/1 Available",
              "StatusNotification 1/2 Available",
              "StatusNotification 1/1 Occupied",
              "StatusNotification 1/1 Available",
            ],
      );
    }
  });

  test("a session on the second connector names it", () => {
    const s = new Drive(adapter201, { evses: [2] });
    s.boot().plugIn(1, 2).start("TAG-1", 1, 2);
    const started = s.runner.frames.find(
      (f) => f.dir === "CP>" && f.action === "TransactionEvent",
    );
    expect((started?.payload as { evse: Json }).evse).toEqual({
      id: 1,
      connectorId: 2,
    });
    const s16 = new Drive(adapter16, { evses: [2] });
    s16.boot().plugIn(1, 2).start("TAG-1", 1, 2);
    const start16 = s16.runner.frames.find(
      (f) => f.dir === "CP>" && f.action === "StartTransaction",
    );
    expect((start16?.payload as { connectorId: number }).connectorId).toBe(2);
  });
});

describe("guards are evaluated on the turn, not before a wait", () => {
  test("a second start while the first waits for its authorization is refused", () => {
    let doc = createStationDocument({
      evses: [1],
      policy: adapter16.defaultPolicy,
    });
    const token = { value: "TAG-1", kind: "ISO14443" };
    const request = (sessionId: string, at: number) =>
      step(doc, {
        type: "RequestStart",
        at,
        evseId: 1,
        connectorId: 1,
        token,
        sessionId,
      });
    const first = request("s-1", 1);
    doc = first.doc;
    expect(first.events.map((e) => e.type)).toEqual(["AuthorizationRequested"]);
    const second = request("s-2", 2);
    doc = second.doc;
    expect(second.events).toEqual([
      {
        type: "CommandRejected",
        at: 2,
        command: "RequestStart",
        reason: "start-pending",
      },
    ]);
    const answered = step(doc, {
      type: "AuthorizationResult",
      at: 3,
      token,
      status: "Accepted",
    });
    expect(Object.keys(answered.doc.sessions)).toEqual(["s-1"]);
    // The one Authorize answer starts one session, not two.
    expect(
      answered.events.filter((e) => e.type === "SessionStarted").length,
    ).toBe(1);
  });

  test("a start whose EVSE was taken during the wait is refused when the answer arrives", () => {
    let doc = createStationDocument({
      evses: [2],
      policy: adapter201.defaultPolicy,
    });
    const token = { value: "TAG-1", kind: "ISO14443" };
    doc = step(doc, {
      type: "RequestStart",
      at: 1,
      evseId: 1,
      connectorId: 1,
      token,
      sessionId: "s-1",
    }).doc;
    // Somebody plugs the other connector of the EVSE in while the CSMS thinks.
    doc = step(doc, { type: "PlugIn", at: 2, evseId: 1, connectorId: 2 }).doc;
    const answered = step(doc, {
      type: "AuthorizationResult",
      at: 3,
      token,
      status: "Accepted",
    });
    expect(answered.doc.sessions).toEqual({});
    expect(answered.events).toEqual([
      {
        type: "CommandRejected",
        at: 3,
        command: "RequestStart",
        reason: "evse-busy",
      },
    ]);
  });

  test("the reducer does not change its input and the document is JSON", () => {
    const freeze = <T>(value: T): T => {
      if (value && typeof value === "object") {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
      }
      return value;
    };
    let doc = freeze(
      createStationDocument({ evses: [1, 2], policy: adapter16.defaultPolicy }),
    );
    const token = { value: "T", kind: "ISO14443" };
    const commands = [
      { type: "Connect", at: 1 },
      { type: "RegistrationResult", at: 2, status: "Accepted", intervalS: 60 },
      { type: "PlugIn", at: 3, evseId: 2, connectorId: 2 },
      {
        type: "RequestStart",
        at: 4,
        evseId: 2,
        connectorId: 2,
        token,
        sessionId: "s",
      },
      { type: "AuthorizationResult", at: 5, token, status: "Accepted" },
      {
        type: "SessionConfirmed",
        at: 6,
        sessionId: "s",
        tokenStatus: "Accepted",
      },
      { type: "SetEnergyRegister", at: 7, evseId: 2, energyWh: 10 },
      { type: "Tick", at: 70_000 },
      { type: "StopSession", at: 70_001, evseId: 2, reason: "Local" },
    ] as const;
    for (const command of commands) doc = freeze(step(doc, command).doc);
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
    expect(doc.rev).toBe(commands.length);
  });
});

describe("snapshot and restore", () => {
  const head = (s: Drive) =>
    s.boot().occupy().start("TAG-1").meter(1500).sample();
  const tail = (s: Drive) => s.meter(4200).sample().stop();

  for (const [version, adapter] of VERSIONS) {
    test(`${version}: a station restored mid-session continues with the same wire`, () => {
      const whole = new Drive(adapter);
      tail(head(whole));

      const first = new Drive(adapter);
      head(first);
      const stored = JSON.stringify(first.runner.snapshot());
      const second = new Drive(adapter, { from: JSON.parse(stored) });
      tail(second);

      const payloads = (s: Drive) =>
        s.runner.frames.map((f) =>
          JSON.stringify([f.dir, f.id, f.action, f.payload]).replace(
            /\d{4}-\d\d-\d\dT[\d:.]+Z/g,
            "<ts>",
          ),
        );
      expect([...payloads(first), ...payloads(second)]).toEqual(
        payloads(whole),
      );
    });
  }

  test("a snapshot of another version is refused", () => {
    const s = new Drive(adapter16);
    s.boot();
    expect(() => new Drive(adapter201, { from: s.runner.snapshot() })).toThrow(
      /OCPP 1.6/,
    );
  });

  test("CALLs made while the link is down wait in the snapshot and go out after a restore", () => {
    let online = true;
    const s = new Drive(adapter16, { online: () => online });
    s.boot().occupy().start("TAG-1");
    online = false;
    s.meter(900).sample().stop();
    const snapshot = JSON.parse(JSON.stringify(s.runner.snapshot()));
    expect(
      snapshot.outbox.queue.map((c: { action: string }) => c.action),
    ).toEqual([
      "MeterValues",
      "StopTransaction",
      "StatusNotification",
      "StatusNotification",
    ]);
    const restored = new Drive(adapter16, { from: snapshot });
    restored.runner.pump();
    expect(restored.calls()).toEqual([
      "MeterValues ",
      "StopTransaction ",
      "StatusNotification 1 Finishing",
      "StatusNotification 1 Available",
    ]);
    const stop = restored.runner.frames.find(
      (f) => f.action === "StopTransaction",
    );
    expect((stop?.payload as { transactionId: number }).transactionId).toBe(1);
  });
});

describe("requests of the CSMS", () => {
  test("the answer falls where the version puts it; the domain events are the same", () => {
    const s16 = new Drive(adapter16).boot().remoteStart().remoteStop();
    const s201 = new Drive(adapter201).boot().remoteStart().remoteStop();
    // What the station sends right after the CSMS's request: 1.6 holds the
    // connector (a status report) and then answers; 2.x answers first.
    const next = (s: Drive<never>) => {
      const frames = s.runner.frames;
      const asked = frames.findIndex(
        (f) => f.dir === "CSMS>" && f.kind === "call",
      );
      return frames[asked + 1].kind;
    };
    expect(next(s16 as Drive<never>)).toBe("call");
    expect(next(s201 as Drive<never>)).toBe("result");
    const kinds = (s: Drive<never>) =>
      s.runner.events
        .map((e) => e.type)
        .filter((t) => t.startsWith("Session") && t !== "SessionEnergyChanged");
    expect(kinds(s16 as Drive<never>)).toEqual([
      "SessionStarted",
      "SessionEnded",
    ]);
    expect(kinds(s201 as Drive<never>)).toEqual(kinds(s16 as Drive<never>));
  });

  for (const [version, adapter] of VERSIONS) {
    test(`${version}: a remote start promised in an answer survives a snapshot`, () => {
      let online = true;
      const s = new Drive(adapter, { online: () => online }).boot();
      online = false;
      s.remoteStart();
      // Accepted, but the answer could not be sent: the start waits in the
      // document, the answer in the outbox.
      const snapshot = JSON.parse(JSON.stringify(s.runner.snapshot()));
      expect(Object.values(snapshot.station.deferred)).toHaveLength(1);
      expect(snapshot.station.sessions).toEqual({});
      const restored = new Drive(adapter, { from: snapshot });
      restored.runner.pump();
      expect(Object.keys(restored.runner.document.sessions)).toHaveLength(1);
      expect(restored.runner.document.deferred).toEqual({});
      expect(restored.calls().some((c) => c.includes("Start"))).toBe(true);
    });

    test(`${version}: a remote start for an inoperative EVSE is rejected`, () => {
      const s = new Drive(adapter).boot().changeAvailability(false);
      s.remoteStart();
      expect(s.runner.frames.at(-1)).toMatchObject({
        dir: "CP>",
        kind: "result",
        payload: { status: "Rejected" },
      });
      expect(s.runner.document.sessions).toEqual({});
    });

    test(`${version}: taking an EVSE out of service waits for its session`, () => {
      const s = new Drive(adapter).boot().occupy().start("TAG-1");
      s.changeAvailability(false);
      expect(s.runner.frames.at(-1)?.payload).toEqual({ status: "Scheduled" });
      const operative = () =>
        connectorViewOf(s.runner.document, 1, 1).operative;
      expect(operative()).toBe(true);
      s.stop();
      expect(operative()).toBe(false);
      expect(JSON.stringify(s.runner.document)).not.toContain(
        '"scheduledAvailability":"inoperative"',
      );
      expect(s.calls().at(-1)).toContain("Unavailable");
    });

    test(`${version}: a remote stop of a session that ended meanwhile does nothing`, () => {
      let online = true;
      const s = new Drive(adapter, { online: () => online })
        .boot()
        .occupy()
        .start("TAG-1");
      online = false;
      s.remoteStop();
      s.stop();
      online = true;
      s.runner.pump();
      const ended = s.runner.events.filter((e) => e.type === "SessionEnded");
      expect(ended).toHaveLength(1);
      expect(s.runner.events.at(-1)).toMatchObject({
        type: "CommandRejected",
        reason: "no-session",
      });
    });
  }
});

describe("timers are state", () => {
  for (const [version, adapter] of VERSIONS) {
    test(`${version}: the heartbeat is due at an instant kept in the document`, () => {
      const s = new Drive(adapter);
      s.boot();
      const due = s.runner.document.timers.heartbeat;
      expect(due - s.now).toBeLessThanOrEqual(3_600_000);
      s.advanceTo(due - 1);
      expect(s.calls().filter((c) => c.startsWith("Heartbeat"))).toEqual([]);
      const restored = new Drive(adapter, {
        from: JSON.parse(JSON.stringify(s.runner.snapshot())),
      });
      restored.advanceTo(due);
      expect(restored.calls()).toEqual(["Heartbeat "]);
      expect(restored.runner.document.timers.heartbeat).toBe(due + 3_600_000);
    });
  }
});

test("a station is about a kilobyte of JSON", () => {
  const s = new Drive(adapter201);
  s.boot().plugIn().start("TAG-1");
  expect(JSON.stringify(s.runner.snapshot()).length).toBeLessThan(2048);
});
