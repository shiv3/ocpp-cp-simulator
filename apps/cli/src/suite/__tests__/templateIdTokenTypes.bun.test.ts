// A profile replaces the id tokens of a bundled template by the ones its CSMS
// knows. The type of a token depends on the token (#1198: a hexadecimal one is
// ISO14443, any other Local), so a template must not fix it: every OCPP 2.x
// template is run with hexadecimal tokens, and every IdToken on the wire, in
// both directions, must be typed ISO14443.
import { describe, expect, test } from "bun:test";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  payloadSourceOf,
  respondersOf,
  shorten,
} from "@ocpp-cp-simulator/core/test/goldenWire/expectationDriver";
import { Rig } from "@ocpp-cp-simulator/core/test/goldenWire/rig";
import { runTemplate } from "@ocpp-cp-simulator/core/test/goldenWire/scenarioCases";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import type { Profile } from "@ocpp-cp-simulator/suite/profile";
import { replaceTokens } from "@ocpp-cp-simulator/suite/tokens";
import { tokenMapOf } from "../hookCalls";

const ID_TOKENS = {
  valid: "A0B1C2D3",
  invalid: "A0B1C2D4",
  expired: "A0B1C2D5",
  blocked: "A0B1C2D6",
  list_a: "A0B1C2D7",
  list_b: "A0B1C2D8",
  list_c: "A0B1C2D9",
};
const HEX = new Set(Object.values(ID_TOKENS));

const WINDOW_MS: Record<string, number> = {
  "full-charging-cycle-201": 6000,
};

/** The tokens a value holds: IdTokens, and the tags of transaction nodes. */
function tokensIn(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => tokensIn(v, out));
  else if (value !== null && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if ((key === "idToken" || key === "tagId") && typeof v === "string") {
        if (v !== "") out.add(v);
      } else tokensIn(v, out);
    }
  }
  return out;
}

/** Every IdToken object of a payload, as `token type`. */
function idTokensOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => idTokensOf(v, out));
  else if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.idToken === "string") out.push(`${o.idToken} ${o.type}`);
    Object.values(o).forEach((v) => idTokensOf(v, out));
  }
  return out;
}

describe("a template run with the hexadecimal tokens of a profile types each ISO14443", () => {
  const profile = { id_tokens: ID_TOKENS } as unknown as Profile;
  for (const t of scenarioTemplates) {
    const own = t.createScenario("CP", 1);
    if (!own.ocppVersions?.includes("2.0.1")) continue;
    const roles = tokenMapOf(t.id, profile);
    // A template without roles is not changed by a profile, but its user can
    // edit the tag; each of its tokens is replaced here.
    const map =
      roles.size > 0
        ? roles
        : new Map([...tokensIn(own)].map((tag) => [tag, ID_TOKENS.valid]));
    if (map.size === 0) continue;
    const run = replaceTokens(own, map);
    test.concurrent(
      t.id,
      async () => {
        const rig = await Rig.create({
          version: "2.0.1",
          responders: respondersOf(run.csmsExpectations ?? {}),
        });
        try {
          await runTemplate(rig, t.id, {
            edit: (def: ScenarioDefinition) => {
              Object.assign(def, replaceTokens(def, map));
              shorten(def);
            },
            payloadFor: payloadSourceOf(run),
            windowMs: WINDOW_MS[t.id] ?? null,
          });
          await rig.csms.settle(400);
          const seen = new Set(
            rig.csms.frames.flatMap((f) => idTokensOf(f.payload)),
          );
          // No token of the template itself is left either.
          expect([...seen].filter((s) => map.has(s.split(" ")[0]!))).toEqual(
            [],
          );
          expect(
            [...seen].filter(
              (s) => HEX.has(s.split(" ")[0]!) && !s.endsWith(" ISO14443"),
            ),
          ).toEqual([]);
          expect([...seen].some((s) => HEX.has(s.split(" ")[0]!))).toBe(true);
        } finally {
          await rig.dispose();
        }
      },
      120_000,
    );
  }
});
