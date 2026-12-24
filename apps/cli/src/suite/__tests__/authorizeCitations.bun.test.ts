import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

/**
 * The `specRefs` of the authorize templates (#1170: C01.FR.07 and 1.6:4.1) are
 * only honest if the run fails when the CSMS accepts a token the profile sets
 * up as refused. A scripted CSMS that refuses the token gives PASS, one that
 * accepts it gives FAIL.
 */
const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

async function outcomeOf(
  version: "1.6" | "2.0.1",
  select: string,
  byToken: Record<string, string>,
): Promise<string> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: version === "2.0.1",
    authorizeByToken: byToken,
  });
  servers.push(server);
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "SPECREFS01",
      "--ocpp",
      version,
      "--select",
      select,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as { results: Array<{ outcome: string }> };
  expect(json.results).toHaveLength(1);
  return json.results[0]!.outcome;
}

const cases = [
  ["1.6", "cert16-tc023-1-authorize-invalid", "CERT023-INV", "Invalid"],
  ["1.6", "cert16-tc023-2-authorize-expired", "CERT023-EXP", "Expired"],
  ["1.6", "cert16-tc023-3-authorize-blocked", "CERT023-BLK", "Blocked"],
  ["2.0.1", "cert201-authorize-invalid", "CERT023-INV", "Invalid"],
  ["2.0.1", "cert201-authorize-expired", "CERT023-EXP", "Expired"],
  ["2.0.1", "cert201-authorize-blocked", "CERT023-BLK", "Blocked"],
] as const;

describe.each(cases)(
  "authorize citation: %s %s",
  (version, id, token, status) => {
    it("PASS when the CSMS refuses the token", async () => {
      expect(await outcomeOf(version, id, { [token]: status })).toBe("PASS");
    }, 60_000);
    it("FAIL when the CSMS accepts the token", async () => {
      expect(await outcomeOf(version, id, { [token]: "Accepted" })).toBe(
        "FAIL",
      );
    }, 60_000);
  },
);

// TC_C_02_CSMS: the tool accepts idTokenInfo.status Invalid or Unknown.
it("cert201-authorize-invalid: PASS when the CSMS answers Unknown", async () => {
  expect(
    await outcomeOf("2.0.1", "cert201-authorize-invalid", {
      "CERT023-INV": "Unknown",
    }),
  ).toBe("PASS");
}, 60_000);
