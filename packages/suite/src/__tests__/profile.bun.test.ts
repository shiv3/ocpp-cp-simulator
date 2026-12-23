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
import { HOOK_CONTRACTS } from "../hookContracts";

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
    // Every name that serves OCPP 1.6 (the example is for a 1.6 CSMS).
    expect(Object.keys(r.profile.hooks ?? {}).sort()).toEqual(
      [...HOOK_NAMES].filter((n) => HOOK_CONTRACTS[n]?.ocpp16).sort(),
    );
    expect(text).not.toMatch(/Bearer |password:\s|pass=|token=/i);
  });

  describe("what a hook's environment adds to the secrets (#1166 review)", () => {
    const secretsFor = (
      command: string,
      env: Record<string, string>,
      extra: Record<string, unknown> = {},
    ) => {
      const { profile } = ok(
        JSON.stringify({ hooks: { h: command }, ...extra }),
      );
      return profileSecrets(profile, env);
    };

    it("does not remove a short, ordinary value: connector 1 stays readable", () => {
      const s = secretsFor('echo "$SHORTV"', { SHORTV: "1" });
      expect(s).not.toContain("1");
    });
    it("does not remove a plain URL, so the CSMS address stays readable", () => {
      const s = secretsFor('curl "$CSMS_API/x"', {
        CSMS_API: "https://csms.example.com/api/v1",
      });
      expect(s).not.toContain("https://csms.example.com/api/v1");
    });
    it("removes a plain value of 8 characters or more", () => {
      expect(secretsFor("echo $OTHER", { OTHER: "value-123456" })).toContain(
        "value-123456",
      );
    });
    it("removes a URL with userinfo or a query, whatever the variable is called", () => {
      const s = secretsFor("echo $A $B", {
        A: "https://u:pw@host.example/x",
        B: "https://host.example/x?sig=abc",
      });
      expect(s).toContain("https://u:pw@host.example/x");
      expect(s).toContain("https://host.example/x?sig=abc");
    });
    it("always removes the value of a variable named like a credential, however short", () => {
      const s = secretsFor(
        'curl -u "$API_USER:$CSMS_API_PASSWORD" "$MY_SECRET"',
        {
          CSMS_API_PASSWORD: "ab",
          MY_SECRET: "7",
          API_USER: "u",
        },
      );
      expect(s).toContain("ab");
      expect(s).toContain("7");
      expect(s).not.toContain("u");
    });
    it("reads -u as an option of curl only", () => {
      const s = secretsFor(
        "curl -d \"$(date -u -d '+1 hour' +%FT%TZ)\" -u admin:pass1 http://h/x",
        {},
      );
      expect(s).toContain("admin:pass1");
      expect(s).not.toContain("-d");
      const none = secretsFor("date -u -d '+1 hour'; tar -u file", {});
      expect(none).not.toContain("-d");
      expect(none).not.toContain("file");
    });
    it("removes the userinfo and the query values of upload_url and firmware_url, and keeps host and path", () => {
      const { profile } = ok(
        JSON.stringify({
          upload_url:
            "https://up:ld9@files.example/up/load?sig=SIGVALUE1&exp=1700000000",
          firmware_url: "https://files.example/fw.bin?X-Amz-Signature=AWSSIG77",
        }),
      );
      const s = profileSecrets(profile, {});
      for (const v of [
        "up:ld9",
        "ld9",
        "SIGVALUE1",
        "1700000000",
        "AWSSIG77",
      ]) {
        expect(s).toContain(v);
      }
      for (const v of ["files.example", "/up/load", "/fw.bin"]) {
        expect(s.some((x) => x === v || x.includes(v))).toBe(false);
      }
    });
  });

  describe("limits and hostile input (#1166 review)", () => {
    it("a YAML alias bomb is an error, not a throw", () => {
      const lines = [
        'a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]',
      ];
      let prev = "a";
      for (const n of "bcdefghi") {
        lines.push(
          `${n}: &${n} [${Array.from({ length: 9 }, () => `*${prev}`).join(",")}]`,
        );
        prev = n;
      }
      const r = parseProfile(lines.join("\n"));
      expect(r.ok).toBe(false);
    });
    it("timeouts above what setTimeout can carry are refused", () => {
      expect(errors("default_timeout: 3000000")[0]).toContain(
        "default_timeout",
      );
      expect(errors("hooks_timeout: 3000000")[0]).toContain("hooks_timeout");
      ok("hooks_timeout: 2000000");
    });
    it("a file above 1 MiB is refused before it is parsed", () => {
      const big = `id_tokens:\n${"  a: b\n".repeat(1)}# ${"x".repeat(1_100_000)}\n`;
      expect(errors(big)[0]).toContain("1 MiB");
    });
    it("more than 100 hooks or 100 id tokens are refused", () => {
      const many = (key: string, n: number) =>
        `${key}:\n${Array.from({ length: n }, (_, i) => `  k${i}: v${i}`).join("\n")}\n`;
      expect(errors(many("hooks", 101)).join(" ")).toContain("hooks");
      expect(errors(many("id_tokens", 101)).join(" ")).toContain("id_tokens");
      ok(many("id_tokens", 100));
    });
  });
});
