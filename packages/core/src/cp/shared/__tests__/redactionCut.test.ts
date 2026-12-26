import { describe, expect, it } from "vitest";

import { redactSensitiveText } from "../redaction";

/**
 * A frame that is cut off (a truncated frame, a log line cut for length) must
 * not leak the start of a secret, wherever the cut falls.
 */
const SECRETS = ["Zq7Xw9PkRm2VbN", "Hd4Ty8LcQs6WfJ", "Gp3Ke5NzUa9XrM"];

const FRAMES: Record<string, string> = {
  authorizationKey: `[2,"u1","ChangeConfiguration",{"key":"AuthorizationKey","value":"${SECRETS[0]}"}]`,
  basicAuthPassword: `[2,"u2","DataTransfer",{"basicAuthPassword":"${SECRETS[1]}","other":1}]`,
  setNetworkProfile: `[2,"u3","SetNetworkProfile",{"configurationSlot":1,"connectionData":{"messageTimeout":30,"ocppCsmsUrl":"wss://csms.example/ocpp","apn":{"apn":"internet","apnUserName":"u","apnPassword":"${SECRETS[1]}"},"vpn":{"server":"vpn.example","user":"u","password":"${SECRETS[2]}","key":"${SECRETS[0]}","type":"IKEv2"}}}]`,
  getConfigurationReply: `[3,"u4",{"configurationKey":[{"key":"AuthorizationKey","readonly":false,"value":"${SECRETS[2]}"}]}]`,
  variable: `[2,"u5","SetVariables",{"setVariableData":[{"component":{"name":"SecurityCtrlr"},"variable":{"name":"BasicAuthPassword"},"attributeValue":"${SECRETS[1]}"}]}]`,
};

const leaks = (text: string): string | null => {
  for (const secret of SECRETS) {
    for (let i = 0; i + 4 <= secret.length; i += 1) {
      const part = secret.slice(i, i + 4);
      if (text.includes(part)) return part;
    }
  }
  return null;
};

describe("a cut frame does not leak the start of a secret", () => {
  for (const [name, frame] of Object.entries(FRAMES)) {
    it(`${name}: every cut position`, () => {
      for (let cut = 0; cut <= frame.length; cut += 1) {
        const text = frame.slice(0, cut);
        const out = redactSensitiveText(text);
        const part = leaks(out);
        if (part !== null) {
          throw new Error(`cut ${cut} leaks "${part}": ${out}`);
        }
      }
    });

    it(`${name}: with a log prefix and the frame cut at the end`, () => {
      for (let cut = 0; cut <= frame.length; cut += 1) {
        const out = redactSensitiveText(`Sent: ${frame.slice(0, cut)}`);
        expect(leaks(out)).toBeNull();
      }
    });
  }

  it("a cut that ends before the secret keeps the frame readable", () => {
    const text =
      '[2,"u1","ChangeConfiguration",{"key":"HeartbeatInterval","val';
    expect(redactSensitiveText(text)).toBe(text);
  });
});
