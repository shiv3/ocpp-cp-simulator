import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { OPEN_TRANSACTIONS_WAIT_MS } from "../inProcessDriver";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

interface Variant {
  readonly name: string;
  readonly ocppVersion: "OCPP-1.6J" | "OCPP-2.0.1";
  readonly ocpp201: boolean;
  /** A template that ends with its transaction running once Reset arrives. */
  readonly template: string;
  readonly call: { action: string; payload: unknown };
  /** The template starts its transaction without a CSMS call. */
  readonly startsOnItsOwn: boolean;
}
const VARIANTS: Variant[] = [
  {
    name: "1.6",
    ocppVersion: "OCPP-1.6J",
    ocpp201: false,
    template: "cert16-tc010-remote-start",
    call: {
      action: "RemoteStartTransaction",
      payload: { idTag: "CERT010", connectorId: 1 },
    },
    startsOnItsOwn: false,
  },
  {
    name: "2.0.1",
    ocppVersion: "OCPP-2.0.1",
    ocpp201: true,
    template: "cert201-reset-onidle",
    call: { action: "Reset", payload: { type: "OnIdle" } },
    startsOnItsOwn: true,
  },
];

/** Runs one template; sends Reset once its transaction has started. */
async function run(
  v: Variant,
  server: ScriptedCsms,
  extra: string[] = [],
  sendReset = true,
): Promise<{ code: number; out: string; err: string; ms: number }> {
  let out = "";
  let err = "";
  const started = Date.now();
  if (sendReset) {
    // Once the transaction has started (it has plugged in, for a template that
    // waits for the call to start it).
    const ready = (): boolean =>
      v.startsOnItsOwn
        ? server.transactionCalls.length > 0
        : server.actions.flat().includes("StatusNotification");
    const poll = setInterval(() => {
      if (ready()) {
        clearInterval(poll);
        setTimeout(
          () => server.callStation(v.call.action, v.call.payload),
          500,
        );
      }
    }, 50);
    setTimeout(() => clearInterval(poll), 25_000);
  }
  const code = await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "OT01",
      "--ocpp-version",
      v.ocppVersion,
      "--select",
      v.template,
      "--json",
      ...extra,
    ],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
  );
  return { code, out, err, ms: Date.now() - started };
}

function csms(v: Variant, extra: object = {}): ScriptedCsms {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: v.ocpp201,
    oneTransactionPerToken: true,
    ...extra,
  });
  servers.push(server);
  return server;
}

describe.each(VARIANTS)(
  "a template that leaves its transaction running ($name, #1202)",
  (v) => {
    it("the transaction is ended when the station closes, and the next run is not refused", async () => {
      const server = csms(v);
      const first = await run(v, server);
      expect(first.err).not.toContain("suite:");
      // The CSMS got exactly one end, with a reason that is neither the
      // driver's nor the CSMS's.
      expect(server.stops).toHaveLength(1);
      expect(JSON.stringify(server.stops[0])).toContain('"Other"');
      // The next run (same token, same CSMS) is not met by a concurrent one.
      await run(v, server);
      expect(server.concurrentRefusals).toBe(0);
      expect(server.stops).toHaveLength(2);
    }, 90_000);

    it("changes nothing in the report of the template", async () => {
      const server = csms(v);
      const { out } = await run(v, server);
      const report = JSON.parse(out) as {
        results: Array<{ outcome: string; run?: unknown }>;
      };
      expect(report.results[0].outcome).toBe("PASS");
      // The end comes after the report was read: not in the transcript.
      expect(out).not.toContain("StopTransaction");
      expect(out).not.toContain("Ended");
    }, 60_000);

    it.skipIf(!v.startsOnItsOwn)(
      "also after a run that hit the cap",
      async () => {
        const server = csms(v);
        // No Reset: the template waits for it, the cap ends the run.
        const r = await run(v, server, ["--template-timeout", "6"], false);
        expect(r.out).toContain("timed out");
        expect(server.stops).toHaveLength(1);
      },
      60_000,
    );

    it("a CALLERROR to the end is one note, and the run goes on", async () => {
      const server = csms(v, { stopAnswer: "callerror" });
      const r = await run(v, server);
      expect(r.err).toMatch(/suite: the CSMS refused the end of 1 transaction/);
      expect(r.code).toBe(0);
    }, 60_000);

    it("a CSMS that never answers the end costs at most the bound", async () => {
      const server = csms(v, { stopAnswer: "silence" });
      const quick = await run(v, csms(v));
      const hung = await run(v, server);
      expect(hung.err).toMatch(/could not be ended before the next template/);
      expect(hung.ms - quick.ms).toBeLessThan(
        OPEN_TRANSACTIONS_WAIT_MS + 3_000,
      );
      expect(hung.code).toBe(0);
    }, 120_000);
  },
);

describe("a template without an open transaction (#1202)", () => {
  it.each([
    ["OCPP-1.6J", "cert16-tc001"],
    ["OCPP-2.0.1", "cert201-cold-boot"],
  ])(
    "%s: sends no extra frame when the station closes",
    async (version, id) => {
      const server = startScriptedCsms({
        boot: () => ({ status: "Accepted", interval: 300 }),
        ocpp201: version === "OCPP-2.0.1",
        oneTransactionPerToken: true,
      });
      servers.push(server);
      let err = "";
      const code = await runSuiteCommand(
        [
          "run",
          "--ws-url",
          server.url,
          "--cp-id",
          "OT02",
          "--ocpp-version",
          version,
          "--select",
          id,
        ],
        { stdout: () => undefined, stderr: (t) => void (err += t) },
      );
      expect(code).toBe(0);
      expect(err).not.toContain("suite:");
      expect(server.stops).toHaveLength(0);
      const all = server.actions.flat();
      expect(all).not.toContain("StopTransaction");
      expect(all).not.toContain("TransactionEvent");
    },
    60_000,
  );
});
