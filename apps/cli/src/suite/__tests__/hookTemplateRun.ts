import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

// Runs one hook-driven template (#1324) through `suite run` against a scripted
// CSMS whose `/call` endpoint one generic hook command posts to.

const servers: ScriptedCsms[] = [];
const dirs: string[] = [];

/** Stops the CSMSs and removes the profiles of the runs so far (afterEach). */
export function cleanUpHookRuns(): void {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** One command that serves every hook name: post the call the suite names. */
function genericHook(server: ScriptedCsms): string {
  const base = server.url.replace("ws://", "http://").replace(/\/$/, "");
  return `printf '{"action":"%s","payload":%s}' "$OCPP_CALL_ACTION" "$OCPP_CALL_PAYLOAD" | curl -fsS -X POST -H 'Content-Type: application/json' --data-binary @- ${base}/call`;
}

export interface HookRunResult {
  readonly outcome: string;
  readonly verdict?: string;
}

/**
 * The suite outcome of `template` on OCPP 2.0.1. `hook` replaces the generic
 * hook command ("true": a CSMS that never sends the call).
 */
export async function runHookTemplate(
  template: string,
  options: Partial<Parameters<typeof startScriptedCsms>[0]> = {},
  hook?: string,
): Promise<HookRunResult> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: true,
    callEndpoint: true,
    ...options,
  });
  servers.push(server);
  const dir = mkdtempSync(join(tmpdir(), "hook-template-"));
  dirs.push(dir);
  const profile = join(dir, "profile.json");
  writeFileSync(
    profile,
    JSON.stringify({
      id_tokens: { valid: "HOOK-VALID" },
      // Fill <firmwareUrl> / <uploadUrl>; without them such a template is skipped.
      firmware_url: "https://fw.example.test/fw.bin",
      upload_url: "https://logs.example.test/upload",
      hooks_timeout: 5,
      // A run whose call never comes ends here, not at the default limit.
      default_timeout: 15,
      hooks: { default: hook ?? genericHook(server) },
    }),
  );
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "HK01",
      "--ocpp-version",
      "OCPP-2.0.1",
      "--select",
      template,
      "--profile",
      profile,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as { results: HookRunResult[] };
  expectOne(json.results, template);
  return json.results[0];
}

function expectOne(results: readonly HookRunResult[], template: string): void {
  if (results.length !== 1) {
    throw new Error(
      `--select ${template} ran ${results.length} templates, expected 1`,
    );
  }
}
