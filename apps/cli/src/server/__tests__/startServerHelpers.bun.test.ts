import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  getGlobalLogFormat,
  setGlobalLogFormat,
} from "@ocpp-cp-simulator/core/cp/shared/Logger";
import type { ChargePointInitOptions } from "../../types";
import {
  expandBootstrap,
  finishWatchSetup,
  labelsNotAppliedNote,
  serverLog,
} from "../startServerHelpers";
import type { ServerOptions } from "../serverOptions";

const bootstrap = (o: Partial<ChargePointInitOptions> = {}) =>
  ({
    cpId: "CP",
    wsUrl: "ws://csms/ocpp",
    connectors: 1,
    ...o,
  }) as ChargePointInitOptions;

const serverOpts = (o: Record<string, unknown>) =>
  o as unknown as ServerOptions;

describe("labelsNotAppliedNote", () => {
  test("no requested labels say nothing", () => {
    expect(labelsNotAppliedNote(undefined, { a: "1" })).toBe("");
  });

  test("the same labels say nothing", () => {
    expect(labelsNotAppliedNote({ a: "1" }, { a: "1" })).toBe("");
  });

  test("a restored charge point with extra labels is not the same", () => {
    expect(labelsNotAppliedNote({ a: "1" }, { a: "1", b: "2" })).toContain(
      "--label not applied",
    );
  });

  test("different values name the stored labels", () => {
    expect(labelsNotAppliedNote({ a: "1" }, { a: "2" })).toBe(
      ' (--label not applied; it keeps its stored labels {"a":"2"})',
    );
  });

  test("a restored charge point with no labels reports an empty object", () => {
    expect(labelsNotAppliedNote({ a: "1" }, undefined)).toBe(
      " (--label not applied; it keeps its stored labels {})",
    );
  });
});

describe("expandBootstrap", () => {
  test("no bootstrap charge point gives an empty fleet", () => {
    expect(expandBootstrap(serverOpts({ bootstrap: null }))).toEqual([]);
  });

  test("no count or a count of 1 gives the bootstrap itself", () => {
    const b = bootstrap();
    expect(expandBootstrap(serverOpts({ bootstrap: b }))).toEqual([b]);
    expect(
      expandBootstrap(serverOpts({ bootstrap: b, bootstrapCount: 1 })),
    ).toEqual([b]);
    expect(
      expandBootstrap(serverOpts({ bootstrap: b, bootstrapCount: 0 })),
    ).toEqual([b]);
  });

  test("a count without a pattern appends a 3-digit index", () => {
    const fleet = expandBootstrap(
      serverOpts({ bootstrap: bootstrap(), bootstrapCount: 3 }),
    );
    expect(fleet.map((c) => c.cpId)).toEqual(["CP001", "CP002", "CP003"]);
  });

  test("a pattern is used for the ids and the rest is shared", () => {
    const fleet = expandBootstrap(
      serverOpts({
        bootstrap: bootstrap({ labels: { site: "a" } }),
        bootstrapCount: 2,
        bootstrapIdPattern: "X-{n}",
      }),
    );
    expect(fleet.map((c) => c.cpId)).toEqual(["X-1", "X-2"]);
    expect(fleet.every((c) => c.wsUrl === "ws://csms/ocpp")).toBe(true);
    expect(fleet.every((c) => c.labels?.site === "a")).toBe(true);
  });

  test("an explicit SOAP callback URL is expanded per station", () => {
    const fleet = expandBootstrap(
      serverOpts({
        bootstrap: bootstrap(),
        bootstrapCount: 2,
        bootstrapIdPattern: "S{n}",
        soapCallbackUrlExplicit: "http://me/soap/S{n}/ChargePointService",
      }),
    );
    expect(fleet.map((c) => c.soapCallbackUrl)).toEqual([
      "http://me/soap/S1/ChargePointService",
      "http://me/soap/S2/ChargePointService",
    ]);
  });

  test("no explicit URL leaves the callback to the registry", () => {
    const fleet = expandBootstrap(
      serverOpts({
        bootstrap: bootstrap(),
        bootstrapCount: 2,
        soapCallbackUrlExplicit: "  ",
      }),
    );
    expect(fleet.every((c) => c.soapCallbackUrl === undefined)).toBe(true);
  });

  test("an explicit URL whose route is not the station id is refused", () => {
    expect(() =>
      expandBootstrap(
        serverOpts({
          bootstrap: bootstrap(),
          bootstrapCount: 2,
          bootstrapIdPattern: "S{n}",
          soapCallbackUrlExplicit: "http://me/soap/FIXED/ChargePointService",
        }),
      ),
    ).toThrow(/route segment is not "S1"/);
  });
});

describe("serverLog", () => {
  const realWrite = process.stderr.write.bind(process.stderr);
  const before = getGlobalLogFormat();
  let out = "";
  beforeEach(() => {
    out = "";
    process.stderr.write = ((chunk: unknown) => {
      out += String(chunk);
      return true;
    }) as never;
  });
  afterEach(() => {
    process.stderr.write = realWrite as never;
    setGlobalLogFormat(before);
  });

  test("plain mode keeps the [server] prefix", () => {
    setGlobalLogFormat("plain");
    serverLog("Listening");
    expect(out).toBe("[server] Listening\n");
  });

  test("JSON mode writes one JSON object per line", () => {
    setGlobalLogFormat("json");
    serverLog("Listening");
    expect(out.endsWith("\n")).toBe(true);
    const line = JSON.parse(out.trim());
    expect(line).toMatchObject({
      level: "INFO",
      type: "Server",
      message: "Listening",
    });
    expect(Number.isNaN(Date.parse(line.timestamp))).toBe(false);
  });
});

describe("finishWatchSetup", () => {
  const fileReload = (paths: string[]) => {
    const calls: string[] = [];
    return {
      calls,
      manager: {
        restoreScenarioWatches: () => calls.push("restore"),
        watchedPaths: () => paths,
      } as never,
    };
  };

  test("without --watch nothing happens", () => {
    const logs: string[] = [];
    finishWatchSetup(null, (m) => logs.push(m));
    expect(logs).toEqual([]);
  });

  test("restores the scenario watches, then reports the count and paths", () => {
    const f = fileReload(["/a.json", "/b.json"]);
    const logs: string[] = [];
    finishWatchSetup(f.manager, (m) => logs.push(m));
    expect(f.calls).toEqual(["restore"]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("re-reading 2 loaded file(s)");
    expect(logs[0]).toContain(": /a.json, /b.json");
  });

  test("with nothing watched it says 0 and lists no paths", () => {
    const f = fileReload([]);
    const logs: string[] = [];
    finishWatchSetup(f.manager, (m) => logs.push(m));
    expect(logs[0]).toContain("re-reading 0 loaded file(s)");
    expect(logs[0].endsWith("(#314)")).toBe(true);
  });
});
