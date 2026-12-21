import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HOOK_NAMES,
  missingForTemplate,
  parseProfile,
  profilePrerequisite,
  profileSecrets,
  templateProfile,
} from "../profile";
import { template } from "./fakeDriver";

const ok = (text: string) => {
  const r = parseProfile(text);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r;
};
const errors = (text: string): string[] => {
  const r = parseProfile(text);
  if (r.ok) throw new Error("expected errors");
  return [...r.errors];
};

describe("profile file (#1166)", () => {
  it("reads YAML and JSON", () => {
    const yaml = ok(`
station: { vendor: V, model: M, serial: S1 }
id_tokens: { valid: TOKEN-OK, invalid: TOKEN-REFUSED }
connector_id: 1
evse_id: 1
default_timeout: 5
hooks_timeout: 30
hooks:
  remote_start: curl -fsS "https://csms.example/start?cp=$OCPP_CP_ID"
`);
    expect(yaml.profile.id_tokens?.valid).toBe("TOKEN-OK");
    expect(yaml.profile.hooks_timeout).toBe(30);
    const json = ok(
      JSON.stringify({
        id_tokens: { valid: "A" },
        hooks: { remote_stop: "true" },
      }),
    );
    expect(json.profile.hooks?.remote_stop).toBe("true");
    expect(json.warnings).toEqual([]);
  });

  it("an unknown key at any level is an error that names it", () => {
    expect(errors("typo_key: 1")).toEqual(["typo_key: unknown key"]);
    expect(errors("station: { vendr: x }")).toEqual([
      "station.vendr: unknown key",
    ]);
  });

  it("wrong types name the key and never echo the value", () => {
    const secret = "SECRET-VALUE-123";
    const all = [
      ...errors(`connector_id: ${secret}`),
      ...errors(`hooks_timeout: [${secret}]`),
      ...errors(`default_timeout: -1`),
      ...errors(`id_tokens: { valid: 12345 }`),
      ...errors(`hooks: { remote_start: [${secret}] }`),
      ...errors(`station: ${secret}`),
      ...errors(`- ${secret}`),
    ].join("\n");
    expect(all).toContain("connector_id: must be a whole number");
    expect(all).toContain("hooks_timeout: must be a number");
    expect(all).toContain(
      "id_tokens.valid: must be a non-empty string (quote it",
    );
    expect(all).toContain("hooks.remote_start: must be a non-empty string");
    expect(all).toContain("station: must be a mapping");
    expect(all).not.toContain(secret);
  });

  it("a YAML syntax error names the line, not the text", () => {
    const [e] = errors("id_tokens: {valid: SECRET-IN-BROKEN-FILE\nhooks: [");
    expect(e).toMatch(/not valid YAML or JSON \(.+, line \d+\)/);
    expect(e).not.toContain("SECRET");
  });

  it("a duplicate key is an error", () => {
    expect(errors("connector_id: 1\nconnector_id: 2").length).toBe(1);
  });

  it("an undocumented hook name is a warning, not an error", () => {
    const r = ok("hooks: { remote_strat: 'true', remote_start: 'true' }");
    expect(r.warnings).toEqual([
      "hooks.remote_strat: not a documented hook name; no bundled template calls it",
    ]);
  });

  it("the templates' view of the profile has no hooks", () => {
    const { profile } = ok(
      "id_tokens: { valid: A }\nhooks: { remote_start: 'curl x' }",
    );
    expect(templateProfile(profile)).toEqual({ id_tokens: { valid: "A" } });
  });

  it("SKIPs a template whose hooks or profile keys are missing, naming each", () => {
    const { profile } = ok(
      "id_tokens: { valid: A }\nhooks: { remote_start: 'true' }",
    );
    const needs = {
      hooks: ["remote_start", "remote_stop"],
      profileKeys: ["id_tokens.valid", "id_tokens.invalid"],
    };
    const t = { ...template("cert16-x"), needs };
    expect(missingForTemplate(t, profile)).toEqual([
      "hook remote_stop",
      "profile key id_tokens.invalid",
    ]);
    expect(profilePrerequisite(profile)(t)).toBe(
      "needs hook remote_stop, profile key id_tokens.invalid, which the profile does not have",
    );
    expect(profilePrerequisite(profile)(template("cert16-y"))).toBeUndefined();
    // The command of a hook is not a profile key a template can read.
    expect(
      missingForTemplate(
        { ...t, needs: { hooks: [], profileKeys: ["hooks.remote_start"] } },
        profile,
      ),
    ).toEqual(["profile key hooks.remote_start"]);
  });

  it("collects what must not be printed: commands, their credentials, the env they use", () => {
    const { profile } = ok(
      JSON.stringify({
        hooks: {
          remote_start: `curl -H "Authorization: Bearer tok-abc123" "https://u:pw9@h/x?api_key=KEY777&cp=$OCPP_CP_ID" -u admin:pass1 -H "X: $MY_TOKEN"`,
        },
      }),
    );
    const secrets = profileSecrets(profile, { MY_TOKEN: "env-token-value" });
    for (const s of [
      "tok-abc123",
      "u:pw9",
      "KEY777",
      "admin:pass1",
      "env-token-value",
    ]) {
      expect(secrets).toContain(s);
    }
    expect(secrets).toContain(profile.hooks!.remote_start);
  });

  it("documents the same hook names the table lists", () => {
    expect(new Set(HOOK_NAMES).size).toBe(HOOK_NAMES.length);
    expect(HOOK_NAMES).toContain("remote_start");
  });

  it("the example profile in the docs is valid, uses documented hook names only, and has no credential", () => {
    const text = readFileSync(
      join(
        import.meta.dir,
        "../../../../docs/examples/suite-profile-rest.yaml",
      ),
      "utf8",
    );
    const r = ok(text);
    expect(r.warnings).toEqual([]);
    expect(Object.keys(r.profile.hooks ?? {}).sort()).toEqual(
      [...HOOK_NAMES]
        .filter((n) => !/variables|on_idle|immediate/.test(n))
        .sort(),
    );
    expect(text).not.toMatch(/Bearer |password:\s|pass=|token=/i);
  });
});
