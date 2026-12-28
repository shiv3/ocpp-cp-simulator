import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOOK_CONTRACTS, hookAction } from "../hookContracts";
import { HOOK_NAMES, parseProfile, profilePrerequisite } from "../profile";
import { template } from "./fakeDriver";

const profileOf = (text: string) => {
  const r = parseProfile(text);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r;
};

/** The names added for the CSMS-initiated calls of the 2.0.1 Part 6 test cases. */
const PART6_NAMES = [
  "set_display_message",
  "change_availability",
  "get_charging_profiles",
  "customer_information",
  "get_display_messages",
  "install_certificate",
  "get_transaction_status",
  "get_monitoring_report",
  "publish_firmware",
  "get_log",
  "unpublish_firmware",
  "set_network_profile",
  "reset_evse",
  "get_base_report",
  "set_variable_monitoring",
  "set_monitoring_level",
  "get_installed_certificates",
  "delete_certificate",
  "clear_variable_monitoring",
  "clear_display_message",
  "set_monitoring_base",
  "get_report",
  "data_transfer",
];

describe("hook contracts", () => {
  it("cover exactly the documented hook names, in the same order", () => {
    expect(Object.keys(HOOK_CONTRACTS)).toEqual([...HOOK_NAMES]);
  });

  it("name a call for at least one version, and every Part 6 name has a payload contract", () => {
    for (const [name, c] of Object.entries(HOOK_CONTRACTS)) {
      expect(c.ocpp16 !== undefined || c.ocpp2 !== undefined).toBe(true);
      for (const action of [c.ocpp16, c.ocpp2]) {
        if (action !== undefined) expect(action).toMatch(/^[A-Z][A-Za-z]+$/);
      }
      if (PART6_NAMES.includes(name)) {
        expect(c.ocpp2).toBeDefined();
        expect(
          (c.templateChooses?.length ?? 0) + (c.csmsChooses?.length ?? 0),
        ).toBeGreaterThan(0);
      }
    }
    expect(PART6_NAMES.every((n) => HOOK_NAMES.includes(n))).toBe(true);
  });

  it("name fields the call's schema has", () => {
    const dir = dirname(
      Bun.resolveSync(
        "@open-ocpp-stack/ocpp-ts/schemas/manifest.json",
        import.meta.dir,
      ),
    );
    for (const [name, c] of Object.entries(HOOK_CONTRACTS)) {
      const fields = [...(c.templateChooses ?? []), ...(c.csmsChooses ?? [])];
      if (fields.length === 0) continue;
      const schemas = [
        ...(c.ocpp16 ? [join(dir, "v16", `${c.ocpp16}.json`)] : []),
        ...(c.ocpp2 ? [join(dir, "v201", `${c.ocpp2}Request.json`)] : []),
      ].map(
        (f) =>
          JSON.parse(readFileSync(f, "utf8")) as {
            properties: Record<string, unknown>;
          },
      );
      for (const field of fields) {
        for (const alternative of field.split(" | ")) {
          const top = alternative.split(".")[0];
          expect({
            name,
            top,
            known: schemas.some((s) => Object.hasOwn(s.properties, top)),
          }).toEqual({ name, top, known: true });
        }
      }
    }
  });

  it("hookAction picks the call of the version", () => {
    expect(hookAction("change_availability", "OCPP-1.6J")).toBe(
      "ChangeAvailability",
    );
    expect(hookAction("get_installed_certificates", "OCPP-2.0.1")).toBe(
      "GetInstalledCertificateIds",
    );
    expect(hookAction("reset_evse", "OCPP-2.1")).toBe("Reset");
    expect(hookAction("reset_evse", "OCPP-1.6J")).toBeUndefined();
    expect(hookAction("no_such_hook", "OCPP-2.0.1")).toBeUndefined();
  });

  it("a profile may name the new hooks without a warning", () => {
    const r = profileOf(
      "hooks:\n  set_display_message: 'true'\n  get_base_report: 'true'\n  data_transfer: 'true'",
    );
    expect(r.warnings).toEqual([]);
  });
});

describe("SKIP for the new hook names", () => {
  const needing = (...hooks: string[]) => ({
    ...template("cert201-x"),
    needs: { hooks, profileKeys: [] },
  });

  it("SKIPs a template whose new hook the profile lacks, naming it", () => {
    const { profile } = profileOf("hooks: { remote_start: 'true' }");
    expect(profilePrerequisite(profile)(needing("set_display_message"))).toBe(
      "needs hook set_display_message, which the profile does not have",
    );
  });

  it("runs it when the profile has the hook or a default", () => {
    for (const text of [
      "hooks: { set_display_message: 'true' }",
      "hooks: { default: 'true' }",
    ]) {
      const { profile } = profileOf(text);
      expect(
        profilePrerequisite(profile)(needing("set_display_message")),
      ).toBeUndefined();
    }
  });

  it("SKIPs a template that names an undocumented hook, even with a default", () => {
    const { profile } = profileOf("hooks: { default: 'true' }");
    expect(profilePrerequisite(profile)(needing("set_display_mesage"))).toBe(
      "names hook set_display_mesage, which is not a documented hook name (docs: scenario-templates.md, Hook names)",
    );
    expect(
      profilePrerequisite(profile)(needing("x_one", "remote_start", "x_two")),
    ).toBe(
      "names hook x_one, hook x_two, which are not documented hook names (docs: scenario-templates.md, Hook names)",
    );
  });
});
