/* eslint-disable @typescript-eslint/no-explicit-any -- test ack/event payloads */
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { Socket } from "socket.io-client";

import {
  STATION_EVENT_KINDS,
  statusToWire,
} from "@ocpp-cp-simulator/contracts/index";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { setProcessSteppedTime, setProcessTimeScale } from "../../timeScale";
import type { CLIEvent } from "../../service";
import type { ChargePointInitOptions } from "../../types";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

// Every kind a client can name is one the stations have (the other direction
// is checked where the events are sent).
STATION_EVENT_KINDS satisfies readonly CLIEvent["event"][];

const servers: TestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

describe("socket.io registry event bridge", () => {
  it("emits a redacted registry added event to registry subscribers", async () => {
    const server = await startAndTrack();
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "registry");

      const nextEvent = waitForMatchingEvent(
        socket,
        (event) => event.kind === "registry" && event.change === "added",
      );
      server.registry.create(cpInit("cp-added"), { seedDefault: false });
      const event = await nextEvent;

      expect(event.cp.cpId).toBe("cp-added");
      expect(event.cp.basicAuth).toEqual({ username: "user" });
      expect(event.cp.wsUrl).toBe("ws://example.test/ocpp");
      expect(JSON.stringify(event)).not.toContain("secret");
      expect(JSON.stringify(event)).not.toContain("user:secret@");
    } finally {
      socket.disconnect();
    }
  });

  it("sends the connector's power with a reading, and no time on the platform clock", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "cp-alpha");
      const next = waitForMatchingEvent(
        socket,
        (event) => event.kind === "cp" && event.evt.event === "meter_value",
      );
      server.registry.get("cp-alpha")!.setMeterValue(1, 1000);
      const { evt } = await next;
      expect(evt.data).toEqual({ connectorId: 1, meterValue: 1000, powerW: 0 });
      expect(evt.timestamp).toBeUndefined();
    } finally {
      socket.disconnect();
    }
  });

  it("stamps the events with the stations' time on a simulated clock", async () => {
    setProcessSteppedTime(Date.parse("2031-02-03T04:00:00Z"));
    try {
      const server = await serverWithCp("cp-alpha", 1);
      const socket = await connectTestClient(server);
      try {
        await subscribe(socket, "cp-alpha");
        const next = waitForMatchingEvent(
          socket,
          (event) => event.kind === "cp" && event.evt.event === "meter_value",
        );
        server.registry.get("cp-alpha")!.setMeterValue(1, 1000);
        expect((await next).evt.timestamp).toBe("2031-02-03T04:00:00.000Z");
      } finally {
        socket.disconnect();
      }
    } finally {
      setProcessTimeScale(1);
    }
  });

  it("does not flood registry updated events when meter values leave the compact summary unchanged", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "registry");
      const service = server.registry.get("cp-alpha");
      if (!service) throw new Error("missing test CP");

      const events = await collectEvents(socket, () => {
        for (let i = 0; i < 5; i++) {
          service.setMeterValue(1, 1000 + i);
        }
      });

      const updated = events.filter(
        (event) => event.kind === "registry" && event.change === "updated",
      );
      expect(updated.length).toBeLessThanOrEqual(1);
    } finally {
      socket.disconnect();
    }
  });

  it("publishes register changes only while a client follows the station", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    server.registry.create(cpInit("cp-beta"), { seedDefault: false });
    const published: string[] = [];
    server.bus.subscribe("*", ({ cpId, evt }) => {
      if (evt.event === "meter_value") {
        published.push(`${cpId} ${evt.data.meterValue}`);
      }
    });
    let wh = 0;
    const move = (): string[] => {
      published.length = 0;
      wh += 100;
      for (const cpId of ["cp-alpha", "cp-beta", "cp-late"]) {
        server.registry.get(cpId)?.setMeterValue(1, wh);
      }
      return [...published];
    };
    const one = await connectTestClient(server);
    const all = await connectTestClient(server);
    try {
      expect(move()).toEqual([]);
      // The registry's own changes say nothing about a register, and the
      // summaries read the registers themselves.
      await subscribe(one, "registry");
      await subscribe(one, "summaries");
      expect(move()).toEqual([]);
      await subscribe(one, "cp-alpha");
      expect(move()).toEqual(["cp-alpha 300"]);
      await subscribe(all, "*");
      // A station that is added while somebody follows all of them.
      server.registry.create(cpInit("cp-late"), { seedDefault: false });
      expect(move()).toEqual(["cp-alpha 400", "cp-beta 400", "cp-late 400"]);
      all.disconnect();
      await sleep(100);
      expect(move()).toEqual(["cp-alpha 500"]);
      await one
        .timeout(2_000)
        .emitWithAck("events.unsubscribe", { scope: "cp-alpha" });
      expect(move()).toEqual([]);
    } finally {
      one.disconnect();
      all.disconnect();
    }
  });

  it("sends only the kinds a client named, of the scope it named", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    server.registry.create(cpInit("cp-beta"), { seedDefault: false });
    const named = {
      fleet: ["connector_status", "registry"],
      station: ["connector_status", "meter_value"],
      transactions: ["transaction_stopped", "log"],
      registry: ["log"],
    };
    const clients = {
      fleet: await connectTestClient(server),
      station: await connectTestClient(server),
      transactions: await connectTestClient(server),
      registry: await connectTestClient(server),
      whole: await connectTestClient(server),
    };
    const got: Record<string, string[]> = {};
    try {
      for (const [name, socket] of Object.entries(clients)) {
        const scope = { fleet: "*", whole: "*", station: "cp-alpha" }[name];
        const ack = await socket
          .timeout(2_000)
          .emitWithAck("events.subscribe", {
            scope: scope ?? name,
            events: named[name as keyof typeof named],
          });
        expect(ack.subscribed).toEqual([scope ?? name]);
        got[name] = [];
        socket.on("event", ({ kind, cpId, evt }) =>
          got[name].push(evt ? `${cpId} ${evt.event}` : kind),
        );
      }
      for (const cpId of ["cp-alpha", "cp-beta"]) {
        server.registry.get(cpId)!.updateConnectorStatus(1, OCPPStatus.Faulted);
        for (const event of ["transaction_started", "transaction_stopped"]) {
          server.bus.publish(cpId, {
            event,
            data: { connectorId: 1, transactionId: 7, tagId: "TAG" },
          } as CLIEvent);
        }
        server.registry.get(cpId)!.setMeterValue(1, 100);
      }
      await sleep(100);
      // By default everything of the scope, as before.
      expect(new Set(got.whole)).toContain("cp-beta log");
      const whole = (keep: RegExp) => got.whole.filter((e) => keep.test(e));
      expect(got.fleet).toEqual(whole(/ connector_status$|^registry$/));
      expect(got.fleet).toContain("registry");
      expect(got.station).toEqual(
        whole(/alpha (connector_status|meter_value)/),
      );
      expect(got.station).toContain("cp-alpha meter_value");
      expect(got.transactions).toEqual([
        "cp-alpha transaction_stopped",
        "cp-beta transaction_stopped",
      ]);
      expect(got.registry).toEqual([]);
    } finally {
      for (const socket of Object.values(clients)) socket.disconnect();
    }
  });

  it("refuses an unknown kind by its name, and an empty list", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const socket = await connectTestClient(server);
    try {
      for (const [events, message] of [
        [["log", "meter_vlaue"], 'unknown event kind "meter_vlaue"'],
        [[], "at least one event kind"],
      ] as const) {
        const params = { scope: "*", events };
        const direct = await socket
          .timeout(2_000)
          .emitWithAck("events.subscribe", params);
        const rpc = await socket
          .timeout(2_000)
          .emitWithAck("rpc", { method: "events.subscribe", params });
        for (const { error } of [direct, rpc]) {
          expect(error.code).toBe("invalid_params");
          expect(error.message).toContain(message);
        }
      }
      const events = await collectEvents(socket, () => {
        server.registry.get("cp-alpha")!.setMeterValue(1, 100);
      });
      expect(events).toEqual([]);
    } finally {
      socket.disconnect();
    }
  });

  it("has a station publish a register event only while somebody wants that kind", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    server.registry.create(cpInit("cp-beta"), { seedDefault: false });
    const published = new Set<string>();
    server.bus.subscribe("*", ({ cpId, evt }) => {
      if (/^(meter_value|connector_soc)$/.test(evt.event))
        published.add(`${cpId} ${evt.event}`);
    });
    let wh = 0;
    const move = (): string[] => {
      published.clear();
      wh += 1;
      for (const cpId of ["cp-alpha", "cp-beta"]) {
        server.registry.get(cpId)?.setMeterValue(1, wh);
        server.registry.get(cpId)?.setConnectorSoc(1, wh);
      }
      return [...published].sort();
    };
    const one = await connectTestClient(server);
    const two = await connectTestClient(server);
    const want = (socket: Socket, scope: string, events?: string[]) =>
      socket.timeout(2_000).emitWithAck("events.subscribe", { scope, events });
    try {
      await want(one, "*", ["status_change", "registry"]);
      await want(two, "cp-alpha", ["log"]);
      expect(move()).toEqual([]);
      await want(two, "cp-alpha", ["connector_soc"]);
      expect(move()).toEqual(["cp-alpha connector_soc"]);
      await want(one, "*", ["meter_value"]);
      expect(move()).toEqual([
        "cp-alpha connector_soc",
        "cp-alpha meter_value",
        "cp-beta meter_value",
      ]);
      // Without a list: everything, as before.
      await want(one, "cp-beta");
      expect(move()).toHaveLength(4);
      // A list given again for a scope replaces the one before.
      await want(one, "*", ["log"]);
      expect(move()).toEqual([
        "cp-alpha connector_soc",
        "cp-beta connector_soc",
        "cp-beta meter_value",
      ]);
      await one
        .timeout(2_000)
        .emitWithAck("events.unsubscribe", { scope: "cp-beta" });
      expect(move()).toEqual(["cp-alpha connector_soc"]);
      // The last one who wants it is gone without a word.
      two.io.engine.close();
      await sleep(100);
      expect(move()).toEqual([]);
    } finally {
      one.disconnect();
      two.disconnect();
    }
  });

  it("sends an event once to a client whose two scopes both deliver it", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const socket = await connectTestClient(server);
    try {
      for (const scope of ["*", "cp-alpha"]) {
        await socket.timeout(2_000).emitWithAck("events.subscribe", {
          scope,
          events: ["meter_value"],
        });
      }
      const events = await collectEvents(socket, () => {
        server.registry.get("cp-alpha")!.setMeterValue(1, 100);
      });
      expect(cpEvents(events)).toHaveLength(1);
    } finally {
      socket.disconnect();
    }
  });

  it("emits registry updated when connector_removed changes the compact summary", async () => {
    const server = await serverWithCp("cp-alpha", 2);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "registry");
      const service = server.registry.get("cp-alpha");
      if (!service) throw new Error("missing test CP");

      const nextUpdated = waitForMatchingEvent(
        socket,
        (event) => event.kind === "registry" && event.change === "updated",
      );
      expect(service.removeConnector(2)).toBe(true);
      const event = await nextUpdated;

      expect(event.cp.cpId).toBe("cp-alpha");
      expect(event.cp.status).toBeString();
    } finally {
      socket.disconnect();
    }
  });

  it("sends an updated for every change of the station's or a connector's status, and for nothing else", async () => {
    const server = await serverWithCp("cp-alpha", 2);
    const service = server.registry.get("cp-alpha");
    if (!service) throw new Error("missing test CP");
    // What the comparison is about, taken from the full status as it is sent.
    const compared = () => {
      const { status, connectors } = statusToWire(service.getStatus());
      return JSON.stringify([
        status,
        connectors.map((connector) => [connector.id, connector.status]),
      ]);
    };
    const connector = (id: number, status: OCPPStatus) => () =>
      service.updateConnectorStatus(id, status, {
        allowInvalidTransition: true,
      });
    const statuses = Object.values(OCPPStatus);
    const changes: [name: string, change: () => unknown][] = [
      ...(
        [
          OCPPStatus.Available,
          OCPPStatus.Unavailable,
          OCPPStatus.Faulted,
        ] as const
      ).map((status): [string, () => unknown] => [
        `station ${status}`,
        () => (service.chargePoint.status = status),
      ]),
      ...[1, 2].flatMap((id) =>
        statuses.map((status): [string, () => unknown] => [
          `connector ${id} ${status}`,
          connector(id, status),
        ]),
      ),
      ["meter", () => service.setMeterValue(1, 4321)],
      ["soc", () => service.setConnectorSoc(1, 55)],
      ["labels", () => service.setLabels({ site: "north" })],
      ["fault text", () => (service.chargePoint.error = "a fault")],
      ["connector removed", () => service.removeConnector(2)],
    ];
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "registry");
      const sentFor: string[] = [];
      const changedBy: string[] = [];
      for (const [name, change] of changes) {
        const before = compared();
        const events = await collectEvents(socket, change);
        if (compared() !== before) changedBy.push(name);
        if (events.some((event) => event.change === "updated"))
          sentFor.push(name);
      }
      expect(sentFor).toEqual(changedBy);
      expect(changedBy).toContain("station Faulted");
      expect(changedBy).toContain("connector 2 SuspendedEV");
      expect(changedBy).toContain("connector removed");
      expect(changedBy).not.toContain("meter");
      expect(changedBy).not.toContain("labels");
    } finally {
      socket.disconnect();
    }
  }, 15_000);

  it("builds the full status only for an updated that is sent", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const service = server.registry.get("cp-alpha");
    if (!service) throw new Error("missing test CP");
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "*");
      const built = spyOn(service, "getStatus");
      const events = await collectEvents(socket, () => {
        for (let i = 1; i <= 50; i++) service.setMeterValue(1, i * 100);
        service.updateConnectorStatus(1, OCPPStatus.Faulted, {
          allowInvalidTransition: true,
        });
        for (let i = 51; i <= 100; i++) service.setMeterValue(1, i * 100);
      });
      const updated = events.filter((event) => event.change === "updated");
      expect(cpEvents(events).length).toBeGreaterThan(100);
      expect(updated).toHaveLength(1);
      expect(built).toHaveBeenCalledTimes(updated.length);
    } finally {
      socket.disconnect();
    }
  });

  it("emits registry updated for a change back to what was sent before the subscriber came", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const service = server.registry.get("cp-alpha");
    if (!service) throw new Error("missing test CP");
    const before = service.getStatus().connectors[0].status;
    // Nobody listens yet: this change is not sent to anybody.
    service.updateConnectorStatus(1, OCPPStatus.Faulted, {
      allowInvalidTransition: true,
    });
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "registry");
      const nextUpdated = waitForMatchingEvent(
        socket,
        (event) => event.kind === "registry" && event.change === "updated",
      );
      service.updateConnectorStatus(1, before as OCPPStatus, {
        allowInvalidTransition: true,
      });
      expect((await nextUpdated).cp.cpId).toBe("cp-alpha");
    } finally {
      socket.disconnect();
    }
  });

  it("sends only the start and end of transactions to the transactions scope", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "transactions");
      const events = await collectEvents(socket, () => {
        server.bus.publish("cp-alpha", {
          event: "meter_value",
          data: { connectorId: 1, meterValue: 1 },
        });
        server.bus.publish("cp-alpha", {
          event: "transaction_started",
          data: { connectorId: 1, transactionId: 7, tagId: "TAG" },
        });
        server.bus.publish("cp-alpha", {
          event: "transaction_stopped",
          data: { connectorId: 1, transactionId: 7 },
        });
      });
      expect(events.map((event) => event.evt?.event)).toEqual([
        "transaction_started",
        "transaction_stopped",
      ]);
    } finally {
      socket.disconnect();
    }
  });

  it("sends cp events without a seq key and no eventSeq in server.info by default", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "cp-alpha");
      const events = await collectEvents(socket, () => {
        server.bus.publish("cp-alpha", {
          event: "meter_value",
          data: { connectorId: 1, meterValue: 1 },
        });
      });
      const cp = cpEvents(events);
      expect(cp).toHaveLength(1);
      expect(Object.keys(cp[0]).sort()).toEqual(["cpId", "evt", "kind"]);
      const info = await socket.timeout(2_000).emitWithAck("rpc", {
        method: "server.info",
        params: {},
      });
      expect(JSON.stringify(info)).not.toContain("eventSeq");
    } finally {
      socket.disconnect();
    }
  });

  it("with --event-seq stamps seq per charge point and server.info says so", async () => {
    const server = await startTestServer({ eventSeq: true });
    servers.push(server);
    server.registry.create(cpInit("cp-alpha"), { seedDefault: false });
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "cp-alpha");
      const events = await collectEvents(socket, () => {
        for (const meterValue of [1, 2]) {
          server.bus.publish("cp-alpha", {
            event: "meter_value",
            data: { connectorId: 1, meterValue },
          });
        }
      });
      const seqs = cpEvents(events).map((e) => e.seq);
      expect(seqs[seqs.length - 1]).toBe(seqs[seqs.length - 2] + 1);
      expect(seqs.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
      const info = await socket.timeout(2_000).emitWithAck("rpc", {
        method: "server.info",
        params: {},
      });
      expect(JSON.stringify(info)).toContain('"eventSeq":true');
    } finally {
      socket.disconnect();
    }
  });

  it("fans one CP event to both star and cpId subscribers", async () => {
    const server = await serverWithCp("cp-alpha", 1);
    const star = await connectTestClient(server);
    const scoped = await connectTestClient(server);
    try {
      await subscribe(star, "*");
      await subscribe(scoped, "cp-alpha");

      const starEvents: any[] = [];
      const scopedEvents: any[] = [];
      star.on("event", (event) => starEvents.push(event));
      scoped.on("event", (event) => scopedEvents.push(event));

      server.bus.publish("cp-alpha", {
        event: "meter_value",
        data: { connectorId: 1, meterValue: 1234 },
      });
      await sleep(100);

      expect(cpEvents(starEvents)).toHaveLength(1);
      expect(cpEvents(scopedEvents)).toHaveLength(1);
      expect(cpEvents(starEvents)[0].cpId).toBe("cp-alpha");
      expect(cpEvents(scopedEvents)[0].cpId).toBe("cp-alpha");
    } finally {
      star.disconnect();
      scoped.disconnect();
    }
  });

  it("pushes an inbound CSMS CALL and its answer to CP subscribers (#396)", async () => {
    const server = await serverWithCp("cp-csms-call", 1);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "cp-csms-call");
      const cp = (server.registry.get("cp-csms-call") as any)._chargePoint;
      const pushed = await collectEvents(socket, () => {
        cp.notifyIncomingCall("Reset", { type: "Soft" }, "m-1");
        cp.notifyIncomingCallCompleted({
          action: "Reset",
          messageId: "m-1",
          outcome: "CallResult",
        });
      });

      expect(
        cpEvents(pushed)
          .filter((e) => e.evt.event.startsWith("csms_call_"))
          .map((e) => [e.cpId, e.evt.event, e.evt.data]),
      ).toEqual([
        [
          "cp-csms-call",
          "csms_call_received",
          { action: "Reset", messageId: "m-1", payload: { type: "Soft" } },
        ],
        [
          "cp-csms-call",
          "csms_call_completed",
          { action: "Reset", messageId: "m-1", outcome: "CallResult" },
        ],
      ]);
    } finally {
      socket.disconnect();
    }
  });

  it("does not leak CP passwords or embedded URL credentials through registry or CP pushes", async () => {
    const server = await startAndTrack();
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "*");

      const nextAdded = waitForMatchingEvent(
        socket,
        (event) => event.kind === "registry" && event.change === "added",
      );
      server.registry.create(cpInit("cp-redact"), { seedDefault: false });
      const added = await nextAdded;

      const nextCp = waitForMatchingEvent(
        socket,
        (event) => event.kind === "cp" && event.cpId === "cp-redact",
      );
      server.bus.publish("cp-redact", {
        event: "log",
        data: {
          level: 1,
          type: "test",
          message: "ws://user:secret@example.test/ocpp",
          password: "secret",
        },
      } as any);
      const cpEvent = await nextCp;

      expect(JSON.stringify(added)).not.toContain("secret");
      expect(JSON.stringify(added)).not.toContain("user:secret@");
      expect(JSON.stringify(cpEvent)).not.toContain("secret");
      expect(JSON.stringify(cpEvent)).not.toContain("user:secret@");
      expect(JSON.stringify(cpEvent)).not.toContain("password");
    } finally {
      socket.disconnect();
    }
  });

  it("does not emit cp.updated after cp.removed (no resurrection)", async () => {
    const server = await serverWithCp("cp-gone", 1);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, "*");
      const events = await collectEvents(socket, () => {
        server.registry.remove("cp-gone");
      });
      const registryEvents = events.filter(
        (event) => event.kind === "registry" && event.cp?.cpId === "cp-gone",
      );
      const lastForCp = registryEvents[registryEvents.length - 1];
      expect(lastForCp?.change).toBe("removed");
      expect(registryEvents.some((event) => event.change === "updated")).toBe(
        false,
      );
    } finally {
      socket.disconnect();
    }
  });
});

async function startAndTrack(): Promise<TestServer> {
  const server = await startTestServer();
  servers.push(server);
  return server;
}

async function serverWithCp(
  cpId: string,
  connectors: number,
): Promise<TestServer> {
  const server = await startAndTrack();
  server.registry.create(cpInit(cpId, connectors), { seedDefault: false });
  return server;
}

function cpInit(cpId: string, connectors = 1): ChargePointInitOptions {
  return {
    cpId,
    wsUrl: "ws://user:secret@example.test/ocpp",
    connectors,
    vendor: "TestVendor",
    model: "TestModel",
    basicAuth: { username: "user", password: "secret" },
    ocppVersion: "OCPP-1.6J",
  };
}

function subscribe(socket: Socket, scope: string): Promise<any> {
  return socket.timeout(2_000).emitWithAck("events.subscribe", { scope });
}

function waitForMatchingEvent(
  socket: Socket,
  predicate: (event: any) => boolean,
  timeoutMs = 2_000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("timed out waiting for socket event"));
    }, timeoutMs);
    const onEvent = (event: any) => {
      if (!predicate(event)) return;
      cleanup();
      resolve(event);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("event", onEvent);
    };
    socket.on("event", onEvent);
  });
}

async function collectEvents(
  socket: Socket,
  trigger: () => void,
): Promise<any[]> {
  const events: any[] = [];
  const onEvent = (event: any) => events.push(event);
  socket.on("event", onEvent);
  try {
    trigger();
    await sleep(100);
  } finally {
    socket.off("event", onEvent);
  }
  return events;
}

function cpEvents(events: any[]): any[] {
  return events.filter((event) => event.kind === "cp");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
