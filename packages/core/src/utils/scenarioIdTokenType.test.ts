/**
 * #1198: a bundled scenario template names no type for a token that is written
 * in it. The type depends on the token (`defaultIdTokenType`), and the suite
 * replaces the token by the one in the operator's profile: a literal type
 * would then make it a token the CSMS does not know. It is filled in where the
 * payload is used (`fillIdTokenTypes`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  defaultIdTokenType,
  fillIdTokenTypes,
} from "@ocpp-cp-simulator/contracts/transactionVocabulary";

const scenariosDir = join(dirname(fileURLToPath(import.meta.url)), "scenarios");

/** Templates that test one certain type may name it; none does so today. */
const NAMES_A_TYPE: readonly string[] = [];

/** Every `{ idToken, type }` pair and every `{ tagId, idTokenType }` pair. */
function tokenTypePairs(node: unknown, out: Array<[string, unknown]> = []) {
  if (Array.isArray(node)) {
    for (const item of node) tokenTypePairs(item, out);
  } else if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if (typeof o.idToken === "string" && "type" in o) {
      out.push([o.idToken, o.type]);
    }
    if (typeof o.tagId === "string" && "idTokenType" in o) {
      out.push([o.tagId, o.idTokenType]);
    }
    for (const v of Object.values(o)) tokenTypePairs(v, out);
  }
  return out;
}

describe("bundled templates: no literal idToken type (#1198)", () => {
  const files = readdirSync(scenariosDir).filter((f) => f.endsWith(".json"));

  it.each(files.filter((f) => !NAMES_A_TYPE.includes(f)))("%s", (file) => {
    const json = JSON.parse(readFileSync(join(scenariosDir, file), "utf8"));
    expect(tokenTypePairs(json)).toEqual([]);
  });
});

describe("defaultIdTokenType (#1198)", () => {
  it.each(["04C0A803", "04a1b2c3d4e5f6", "ABCD", "00"])(
    "keeps ISO14443 for the hexadecimal token %s",
    (token) => {
      expect(defaultIdTokenType(token)).toBe("ISO14443");
    },
  );
  it.each(["CERT003", "DEMO-TAG-2", "TAG-T", "04C0A80G", "", "04 C0"])(
    "sends Local for the token %j",
    (token) => {
      expect(defaultIdTokenType(token)).toBe("Local");
    },
  );
});

describe("fillIdTokenTypes (#1198)", () => {
  it("types an IdToken written without a type by its token", () => {
    expect(
      fillIdTokenTypes({
        idToken: { idToken: "CERT010" },
        localAuthorizationList: [{ idToken: { idToken: "A0B1C2D3" } }],
      }),
    ).toEqual({
      idToken: { idToken: "CERT010", type: "Local" },
      localAuthorizationList: [
        { idToken: { idToken: "A0B1C2D3", type: "ISO14443" } },
      ],
    });
  });

  it.each([
    { idToken: { idToken: "A0B1C2D3", type: "KeyCode" } },
    { idToken: { idToken: "TAG", type: undefined } },
    { idToken: "TAG" },
    { idTag: "A0B1C2D3" },
    { idTokenInfo: { groupIdToken: { idToken: "GROUP" } } },
    { vendorId: "v", data: { idToken: { idToken: "TAG" } } },
    { customData: { vendorId: "v", idToken: { idToken: "TAG" } } },
  ])("leaves %j as it is", (payload) => {
    expect(fillIdTokenTypes(payload)).toEqual(payload);
  });
});
