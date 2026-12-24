import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

const VARIANTS = [
  { version: "OCPP-1.6J", ocpp201: false, id: "cert16-tc064-data-transfer" },
  { version: "OCPP-2.0.1", ocpp201: true, id: "cert201-data-transfer" },
] as const;

async function outcome(
  v: (typeof VARIANTS)[number],
  dataTransferAnswer: { status: string } | "callerror" | undefined,
): Promise<{ outcome: string; reason?: string; verdict?: string }> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: v.ocpp201,
    ...(dataTransferAnswer ? { dataTransferAnswer } : {}),
  });
  servers.push(server);
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "DT01",
      "--ocpp-version",
      v.version,
      "--select",
      v.id,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as {
    results: Array<{
      outcome: string;
      reason?: string;
      verdict?: string;
    }>;
  };
  const r = json.results[0];
  return r;
}

// The status a CSMS may answer for a vendor id it does not know (#1201).
describe.each(VARIANTS)("$id", (v) => {
  it.each(["Rejected", "UnknownVendorId", "UnknownMessageId"])(
    "passes for %s",
    async (status) => {
      expect((await outcome(v, { status })).outcome).toBe("PASS");
    },
    40_000,
  );

  // OCPP 1.6 4.3 and 2.0.1 P02.FR.06: a recipient without an implementation
  // for the vendor id SHALL answer UnknownVendorId, so Accepted fails.
  it("fails for Accepted: a CSMS that does not know the vendor must not accept", async () => {
    const got = await outcome(v, { status: "Accepted" });
    expect(got.outcome).toBe("FAIL");
  }, 40_000);

  it("fails for a status that is not a DataTransferStatus", async () => {
    expect((await outcome(v, { status: "Maybe" })).outcome).not.toBe("PASS");
  }, 40_000);

  it("fails for an answer without a status", async () => {
    expect((await outcome(v, undefined)).outcome).not.toBe("PASS");
  }, 40_000);

  it("fails for a CALLERROR", async () => {
    expect((await outcome(v, "callerror")).outcome).not.toBe("PASS");
  }, 40_000);
});
