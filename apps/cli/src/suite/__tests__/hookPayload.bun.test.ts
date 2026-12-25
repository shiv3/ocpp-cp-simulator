import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillIdTokenTypes } from "@ocpp-cp-simulator/contracts/transactionVocabulary";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import { requestSchemaKey } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/requestSchemaKey";
import { schemas, validationErrors } from "@ocpp-cp-simulator/ocpp/index";
import {
  resolveCall,
  type ExpectedCall,
} from "@ocpp-cp-simulator/suite/hookCall";
import { createCallHooks } from "../hookCalls";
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
            complete: fillIdTokenTypes,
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

describe("what a hook is told about the transaction id (#1166 review)", () => {
  const seen: Array<{ transactionId: string; error?: string }> = [];
  const runner = {
    run: async (
      _name: string,
      ctx: { transactionId: string; call?: { error?: string } },
    ) => {
      seen.push({
        transactionId: ctx.transactionId,
        ...(ctx.call?.error === undefined ? {} : { error: ctx.call.error }),
      });
      return { exitCode: 0, timedOut: false, stderrTail: "" };
    },
    killAll: () => undefined,
  };
  const run = async (version: string, transactionId: string) => {
    seen.length = 0;
    const hooks = createCallHooks({
      runner,
      profile: {},
      templateId: version.includes("1.6")
        ? "cert16-tc012-remote-stop"
        : "cert201-remote-stop",
      ocppVersion: version,
    });
    const node = (
      version.includes("1.6")
        ? scenarioTemplates.find((t) => t.id === "cert16-tc012-remote-stop")
        : scenarioTemplates.find((t) => t.id === "cert201-remote-stop")
    )!.csmsExpectations!.calls![0]!.node!;
    await hooks.run(
      "remote_stop",
      {
        cpId: "P",
        connectorId: 1,
        evseId: 1,
        idToken: "",
        transactionId,
        nodeId: node,
        waitedMs: 0,
      } as never,
      new AbortController().signal,
    );
    return seen[0]!;
  };

  it("1.6: an id that is not a whole number is empty, with the reason", async () => {
    const got = await run("OCPP-1.6J", '1,"chargeBoxIdList":["VICTIM"]');
    expect(got.transactionId).toBe("");
    expect(got.error).toContain("whole number");
  });
  it("1.6: a whole number reaches the hook as it is", async () => {
    expect((await run("OCPP-1.6J", "17")).transactionId).toBe("17");
  });
  it("2.x: the id is a free string and stays as it is", async () => {
    expect((await run("OCPP-2.0.1", 'a"b,c')).transactionId).toBe('a"b,c');
  });
});

describe("--fail-on-skip on the command line (#1166 review)", () => {
  const select = "cert16-tc010-remote-start";
  const skipped = "cert16-tc044-1-firmware-update";
  const both = async (extra: string[]) => {
    const server = csms();
    return suite(server, {}, select, ["--select", skipped, ...extra]);
  };
  it("a run with a PASS and a SKIP exits 0 by default", async () => {
    const r = await both([]);
    expect(JSON.parse(r.out).summary).toMatchObject({ pass: 1, skip: 1 });
    expect(r.code).toBe(0);
  }, 90_000);
  it("exits 1 with --fail-on-skip and says why", async () => {
    const r = await both(["--fail-on-skip"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).exitReason).toContain("--fail-on-skip");
  }, 90_000);
});

describe("the call follows the profile", () => {
  /** The payload of cert201-remote-start's call, as a hook gets it. */
  const payloadFor = async (
    profile: Parameters<typeof createCallHooks>[0]["profile"],
  ): Promise<Record<string, unknown>> => {
    let payload = "";
    const runner = {
      run: async (_n: string, ctx: { call?: { payload?: string } }) => {
        payload = ctx.call?.payload ?? "";
        return { exitCode: 0, timedOut: false, stderrTail: "" };
      },
      killAll: () => undefined,
    };
    const t = scenarioTemplates.find((x) => x.id === "cert201-remote-start")!;
    const hooks = createCallHooks({
      runner,
      profile,
      templateId: t.id,
      ocppVersion: "OCPP-2.0.1",
    });
    await hooks.run(
      "remote_start",
      {
        cpId: "P",
        connectorId: 2,
        evseId: 2,
        idToken: "",
        transactionId: "",
        nodeId: t.csmsExpectations!.calls![0]!.node!,
        waitedMs: 0,
      } as never,
      new AbortController().signal,
    );
    return JSON.parse(payload) as Record<string, unknown>;
  };

  it("connector_id 2 and evse_id 2 reach the payload (#1166 review)", async () => {
    const payload = await payloadFor({ connector_id: 2, evse_id: 2 });
    expect(payload.evseId).toBe(2);
  });
  it("the type of the id token is the one of the profile's token (#1198)", async () => {
    expect((await payloadFor({})).idToken).toMatchObject({ type: "Local" });
    expect(
      (await payloadFor({ id_tokens: { valid: "A0B1C2D3" } })).idToken,
    ).toEqual({ idToken: "A0B1C2D3", type: "ISO14443" });
  });
});
