import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import { requestSchemaKey } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/requestSchemaKey";
import { schemas, validationErrors } from "@ocpp-cp-simulator/ocpp/index";
import {
  resolveCall,
  type ExpectedCall,
} from "@ocpp-cp-simulator/suite/hookCall";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("every cert call example is a valid request once resolved (#1166)", () => {
  const certs = scenarioTemplates.filter((t) => /^cert(16|201)-/.test(t.id));
  it("finds the cert templates", () => {
    expect(certs.length).toBeGreaterThan(60);
  });
  for (const t of certs) {
    const is16 = t.id.startsWith("cert16-");
    const versions = is16
      ? ([["OCPP-1.6J", "V16"]] as const)
      : ([
          ["OCPP-2.0.1", "V201"],
          ["OCPP-2.1", "V21"],
        ] as const);
    for (const [wire, suffix] of versions) {
      it(`${t.id} on ${wire}`, () => {
        const calls = (t.csmsExpectations?.calls ?? []) as ExpectedCall[];
        for (const call of calls) {
          const out = resolveCall({
            call,
            nodeId: call.node ?? "",
            ocppVersion: wire,
            transactionId: is16 ? "17" : "7b0f2a9e-uuid",
            uploadUrl: "http://upload.example/up",
            firmwareUrl: "http://fw.example/fw.bin",
            tokens: new Map(),
            now: Date.UTC(2026, 11, 21, 6, 0, 0),
          });
          expect(out.error, `${call.action}: ${out.error}`).toBeUndefined();
          expect(out.payload, call.action).toBeDefined();
          // The wire form: no placeholder is left.
          expect(out.payload).not.toMatch(/<[A-Za-z][^<>]*>/);
          const table =
            suffix === "V16"
              ? schemas.v16
              : suffix === "V201"
                ? schemas.v201
                : schemas.v21;
          const schema = (table as Record<string, object | undefined>)[
            requestSchemaKey(call.action, suffix)
          ];
          expect(schema, `${call.action} has no request schema`).toBeDefined();
          expect(
            validationErrors(schema!, JSON.parse(out.payload!)),
            `${t.id} ${call.action} ${out.payload}`,
          ).toEqual([]);
        }
      });
    }
  }
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "hook-payload-"));
  dirs.push(d);
  return d;
}

/** One command that serves every hook name: post the call the suite names. */
function genericHook(server: ScriptedCsms): string {
  const base = server.url.replace("ws://", "http://").replace(/\/$/, "");
  return [
    `[ -n "$OCPP_CALL_PAYLOAD" ] || { echo "no payload: $OCPP_CALL_ERROR" >&2; exit 1; }`,
    `printf '{"action":"%s","payload":%s}' "$OCPP_CALL_ACTION" "$OCPP_CALL_PAYLOAD" | curl -fsS -X POST -H 'Content-Type: application/json' --data-binary @- ${base}/call`,
  ].join("\n");
}

async function suite(
  server: ScriptedCsms,
  profile: Record<string, unknown>,
  select: string,
  extra: string[] = [],
): Promise<{ code: number; out: string; err: string }> {
  const file = join(tmp(), "profile.json");
  writeFileSync(
    file,
    JSON.stringify({ ...profile, hooks: { default: genericHook(server) } }),
  );
  let out = "";
  let err = "";
  const code = await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "PL01",
      "--select",
      select,
      "--profile",
      file,
      "--json",
      ...extra,
    ],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
  );
  return { code, out, err };
}
const csms = (
  options: Partial<Parameters<typeof startScriptedCsms>[0]> = {},
) => {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted" }),
    callEndpoint: true,
    ...options,
  });
  servers.push(server);
  return server;
};

describe("one generic hook serves the templates (#1166)", () => {
  it("posts the template's own call, with the profile's token in call, scenario and assertion", async () => {
    const server = csms();
    const { code, out } = await suite(
      server,
      { id_tokens: { valid: "REAL-TOKEN-1" } },
      "cert16-tc010-remote-start",
    );
    expect(JSON.parse(out).summary).toMatchObject({
      pass: 1,
      fail: 0,
      skip: 0,
    });
    expect(code).toBe(0);
    expect(server.callRequests).toEqual([
      {
        action: "RemoteStartTransaction",
        payload: { connectorId: 1, idTag: "REAL-TOKEN-1" },
      },
    ]);
    // The station started with the profile's token, not the template's.
    expect(JSON.stringify(server.transactionCalls)).toContain("REAL-TOKEN-1");
    expect(JSON.stringify(server.transactionCalls)).not.toContain("CERT010");
  }, 60_000);

  it("without a token for the role the template's own token stays", async () => {
    const server = csms();
    const { out } = await suite(
      server,
      { id_tokens: { invalid: "NOT-USED-HERE" } },
      "cert16-tc010-remote-start",
    );
    expect(JSON.parse(out).summary).toMatchObject({ pass: 1 });
    expect(server.callRequests[0]!.payload).toEqual({
      connectorId: 1,
      idTag: "CERT010",
    });
  }, 60_000);

  it("waits for the 1.6 transaction id, so the remote stop names the transaction", async () => {
    const server = csms({ startTransactionDelayMs: 800 });
    const { out } = await suite(
      server,
      { hooks_timeout: 20 },
      "cert16-tc012-remote-stop",
    );
    expect(JSON.parse(out).summary).toMatchObject({ pass: 1, fail: 0 });
    expect(server.callRequests).toEqual([
      { action: "RemoteStopTransaction", payload: { transactionId: 1 } },
    ]);
  }, 60_000);

  it("a default hook means no template is skipped for a missing hook name", async () => {
    const server = csms();
    const { out } = await suite(server, {}, "cert16-tc010-remote-start");
    expect(JSON.parse(out).coverage).toMatchObject({ skipped: 0 });
  }, 60_000);

  it("skips a template whose call needs a profile key the profile lacks, and runs it with the key", async () => {
    const server = csms();
    const skipped = await suite(server, {}, "cert16-tc044-1-firmware-update");
    const summary = JSON.parse(skipped.out);
    expect(summary.summary).toMatchObject({ skip: 1, fail: 0 });
    expect(summary.results[0].skipReason).toContain("firmware_url");
    expect(server.callRequests).toEqual([]);
    expect(skipped.code).toBe(2);

    const ran = await suite(
      server,
      { firmware_url: "http://fw.example/fw.bin" },
      "cert16-tc044-1-firmware-update",
    );
    expect(JSON.parse(ran.out).summary).toMatchObject({ skip: 0 });
    const call = server.callRequests[0]!;
    expect(call.action).toBe("UpdateFirmware");
    expect(call.payload).toMatchObject({
      location: "http://fw.example/fw.bin",
    });
    expect(JSON.stringify(call.payload)).not.toContain("<");
  }, 90_000);
});
