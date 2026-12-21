import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_CALL_PAYLOAD_BYTES,
  profileKeysOfCall,
  resolveCall,
  tokenOfExample,
  type ExpectedCall,
  type ResolveInput,
} from "../hookCall";
import { createShellHookRunner, type HookContext } from "../hookRunner";
import { createRedactor } from "../redact";
import { parseProfile, missingForTemplate } from "../profile";
import { replaceTokens, tokenReplacements } from "../tokens";
import { template } from "./fakeDriver";

const base: ResolveInput = {
  call: undefined,
  nodeId: "n1",
  ocppVersion: "OCPP-1.6J",
  transactionId: "",
  tokens: new Map(),
  now: Date.UTC(2026, 11, 21, 6, 0, 0),
};

describe("the call a hook is told about (#1166)", () => {
  it("resolves <transactionId> to a number on 1.6 and a string on 2.x", () => {
    const call = {
      action: "RemoteStopTransaction",
      node: "n1",
      example: { transactionId: "<transactionId>" },
    };
    expect(resolveCall({ ...base, call, transactionId: "17" })).toEqual({
      action: "RemoteStopTransaction",
      payload: '{"transactionId":17}',
    });
    expect(
      resolveCall({
        ...base,
        call,
        ocppVersion: "OCPP-2.0.1",
        transactionId: "7b0f-uuid",
      }).payload,
    ).toBe('{"transactionId":"7b0f-uuid"}');
  });

  it("leaves the payload empty, with the reason, when the id is missing or not a 1.6 number", () => {
    const call = { action: "A", example: { transactionId: "<transactionId>" } };
    const none = resolveCall({ ...base, call });
    expect(none.payload).toBeUndefined();
    expect(none.error).toContain("<transactionId>");
    const odd = resolveCall({ ...base, call, transactionId: "abc" });
    expect(odd.payload).toBeUndefined();
    expect(odd.error).toContain("whole number");
  });

  it("resolves <now+Ns> to an ISO time and the two URLs from the profile", () => {
    const call = {
      action: "UpdateFirmware",
      example: {
        location: "<firmwareUrl>",
        retrieveDate: "<now+0s>",
        expiryDate: "<now+3600s>",
        upload: "<uploadUrl>/x",
      },
    };
    const out = resolveCall({
      ...base,
      call,
      firmwareUrl: "http://fw.example/f.bin",
      uploadUrl: "http://up.example",
    });
    expect(JSON.parse(out.payload!)).toEqual({
      location: "http://fw.example/f.bin",
      retrieveDate: "2026-12-21T06:00:00.000Z",
      expiryDate: "2026-12-21T07:00:00.000Z",
      upload: "http://up.example/x",
    });
    expect(profileKeysOfCall(call).sort()).toEqual([
      "firmware_url",
      "upload_url",
    ]);
  });

  it("never sends a literal placeholder", () => {
    for (const example of [
      { location: "<firmwareUrl>" },
      { x: "<surprise>" },
      { nested: [{ y: "a <uploadUrl> b" }] },
    ]) {
      const out = resolveCall({ ...base, call: { action: "A", example } });
      expect(out.payload).toBeUndefined();
      expect(out.error).toBeDefined();
    }
  });

  it("says so when the template lists no call for the node", () => {
    const out = resolveCall({ ...base, call: undefined, nodeId: "wait-x" });
    expect(out.payload).toBeUndefined();
    expect(out.error).toContain("wait-x");
  });

  it("replaces tokens by the profile's, whole tokens only", () => {
    const tokens = tokenReplacements(
      { CERT010: "valid", "CERT023-INV": "invalid", "LIST-A": "list_a" },
      { valid: "REAL-1", invalid: "REAL-BAD" },
    );
    expect([...tokens]).toEqual([
      ["CERT010", "REAL-1"],
      ["CERT023-INV", "REAL-BAD"],
    ]);
    const out = resolveCall({
      ...base,
      call: {
        action: "RemoteStartTransaction",
        example: { idTag: "CERT010", connectorId: 1 },
      },
      tokens,
    });
    expect(out.payload).toBe('{"idTag":"REAL-1","connectorId":1}');
    expect(
      replaceTokens(
        {
          a: "CERT010",
          b: "StartTransaction carries idTag CERT010",
          c: "CERT0101",
          d: ["XCERT010"],
        },
        tokens,
      ),
    ).toEqual({
      a: "REAL-1",
      b: "StartTransaction carries idTag REAL-1",
      c: "CERT0101",
      d: ["XCERT010"],
    });
    // Without a profile entry for the role the template's token stays.
    expect(tokenReplacements({ CERT010: "valid" }, { invalid: "x" }).size).toBe(
      0,
    );
    expect(tokenReplacements({ CERT010: "valid" }, undefined).size).toBe(0);
  });

  it("refuses a payload above the limit instead of cutting it", () => {
    const out = resolveCall({
      ...base,
      call: {
        action: "SendLocalList",
        example: { big: "x".repeat(MAX_CALL_PAYLOAD_BYTES + 1) },
      },
    });
    expect(out.payload).toBeUndefined();
    expect(out.error).toContain("above the limit");
  });

  it("reads the token of an example", () => {
    expect(tokenOfExample({ idTag: "T1" })).toBe("T1");
    expect(
      tokenOfExample({ idToken: { idToken: "T2", type: "ISO14443" } }),
    ).toBe("T2");
    expect(tokenOfExample({ connectorId: 1 })).toBe("");
    expect(tokenOfExample(undefined)).toBe("");
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const ctx: HookContext = {
  cpId: "CP1",
  connectorId: 1,
  evseId: 1,
  idToken: "",
  transactionId: "",
};

describe("the hook runner and the call (#1166)", () => {
  it("hands the call over through the environment, a large payload whole", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hookcall-"));
    dirs.push(dir);
    const out = join(dir, "out");
    const payload = JSON.stringify({ big: "y".repeat(60_000) });
    const runner = createShellHookRunner({
      commands: {
        default: `printf '%s|%s|%s|%s' "$OCPP_TEMPLATE_ID" "$OCPP_CALL_ACTION" "$OCPP_CALL_ERROR" "\${#OCPP_CALL_PAYLOAD}" > ${out}`,
      },
      timeoutMs: 5000,
    });
    const result = await runner.run(
      "any_name",
      { ...ctx, templateId: "cert16-x", call: { action: "Reset", payload } },
      new AbortController().signal,
    );
    expect(result.exitCode).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(`cert16-x|Reset||${payload.length}`);
  });

  it("gives the reason, no payload and no action when the call could not be resolved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hookcall-"));
    dirs.push(dir);
    const out = join(dir, "out");
    const runner = createShellHookRunner({
      commands: {
        h: `printf '[%s][%s][%s]' "$OCPP_CALL_ACTION" "$OCPP_CALL_PAYLOAD" "$OCPP_CALL_ERROR" > ${out}`,
      },
      timeoutMs: 5000,
    });
    await runner.run(
      "h",
      { ...ctx, call: { error: "<uploadUrl>: the profile has no upload_url" } },
      new AbortController().signal,
    );
    expect(readFileSync(out, "utf8")).toBe(
      "[][][<uploadUrl>: the profile has no upload_url]",
    );
  });

  it("does not take its inherited OCPP_CALL_* values from the caller's environment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hookcall-"));
    dirs.push(dir);
    const out = join(dir, "out");
    const runner = createShellHookRunner({
      commands: { h: `printf '[%s]' "$OCPP_CALL_PAYLOAD" > ${out}` },
      timeoutMs: 5000,
      env: { PATH: process.env.PATH, OCPP_CALL_PAYLOAD: "from-the-caller" },
    });
    await runner.run("h", ctx, new AbortController().signal);
    expect(readFileSync(out, "utf8")).toBe("[]");
  });

  it("counts the wait for a transaction id within the time limit", async () => {
    const runner = createShellHookRunner({
      commands: { h: "sleep 5" },
      timeoutMs: 1500,
    });
    const started = Date.now();
    const result = await runner.run(
      "h",
      { ...ctx, waitedMs: 1200 },
      new AbortController().signal,
    );
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(1200);
  });

  it("uses the default hook for a name without its own command, and the own command first", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hookcall-"));
    dirs.push(dir);
    const out = join(dir, "out");
    const runner = createShellHookRunner({
      commands: {
        default: `printf default > ${out}`,
        reset_soft: `printf own > ${out}`,
      },
      timeoutMs: 5000,
    });
    await runner.run("remote_start", ctx, new AbortController().signal);
    expect(readFileSync(out, "utf8")).toBe("default");
    await runner.run("reset_soft", ctx, new AbortController().signal);
    expect(readFileSync(out, "utf8")).toBe("own");
  });

  it("does not signal a process group again after the shell has exited", async () => {
    const spy = spyOn(process, "kill");
    try {
      const runner = createShellHookRunner({
        commands: { h: "true" },
        timeoutMs: 5000,
      });
      await runner.run("h", ctx, new AbortController().signal);
      const groupKills = spy.mock.calls.filter(
        ([pid]) => typeof pid === "number" && pid < 0,
      );
      expect(groupKills).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 100));
      expect(
        spy.mock.calls.filter(([pid]) => typeof pid === "number" && pid < 0),
      ).toHaveLength(1);
      runner.killAll();
      expect(
        spy.mock.calls.filter(([pid]) => typeof pid === "number" && pid < 0),
      ).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("profile keys and the default hook (#1166)", () => {
  it("reads upload_url, firmware_url and a default hook", () => {
    const parsed = parseProfile(
      "upload_url: http://u.example\nfirmware_url: http://f.example\nhooks:\n  default: echo\n",
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.warnings).toEqual([]);
    const bad = parseProfile("upload_url: 5\n");
    expect(bad.ok).toBe(false);
  });

  it("a default hook serves every name; a missing profile key still skips", () => {
    const profile = parseProfile("hooks:\n  default: echo\n");
    if (!profile.ok) throw new Error("profile");
    const needsHooks = template("t", {
      needs: { hooks: ["remote_start", "reset_soft"], profileKeys: [] },
    });
    expect(missingForTemplate(needsHooks, profile.profile)).toEqual([]);
    const needsUrl = template("u", {
      needs: { hooks: ["update_firmware"], profileKeys: ["firmware_url"] },
    });
    expect(missingForTemplate(needsUrl, profile.profile)).toEqual([
      "profile key firmware_url",
    ]);
    const without = parseProfile("hooks:\n  reset_soft: echo\n");
    if (!without.ok) throw new Error("profile");
    expect(missingForTemplate(needsHooks, without.profile)).toEqual([
      "hook remote_start",
    ]);
  });
});

describe("the connector of a call follows the run's (#1166 review)", () => {
  const call = (example: Record<string, unknown>): ExpectedCall => ({
    action: "X",
    node: "n",
    example,
  });
  const out = (
    example: Record<string, unknown>,
    ocppVersion: string,
    connectorId: number,
    evseId: number,
  ) =>
    JSON.parse(
      resolveCall({
        call: call(example),
        nodeId: "n",
        ocppVersion,
        transactionId: "",
        tokens: new Map(),
        now: 0,
        connectorId,
        evseId,
      }).payload!,
    );

  it("1.6: connectorId equal to the template's own becomes the run's", () => {
    expect(out({ connectorId: 1 }, "OCPP-1.6J", 2, 1)).toEqual({
      connectorId: 2,
    });
  });
  it("1.6: 0 and a deliberate other connector stay", () => {
    expect(out({ connectorId: 0 }, "OCPP-1.6J", 2, 1)).toEqual({
      connectorId: 0,
    });
    expect(out({ connectorId: 99 }, "OCPP-1.6J", 2, 1)).toEqual({
      connectorId: 99,
    });
  });
  it("2.x: evseId and connectorId follow evse_id and connector_id", () => {
    expect(out({ evseId: 1, connectorId: 1 }, "OCPP-2.0.1", 3, 2)).toEqual({
      evseId: 2,
      connectorId: 3,
    });
    expect(out({ evse: { id: 1, connectorId: 1 } }, "OCPP-2.1", 3, 2)).toEqual({
      evse: { id: 2, connectorId: 3 },
    });
  });
  it("other ids that happen to be 1 stay (a reservation id)", () => {
    expect(out({ id: 1, evseId: 1 }, "OCPP-2.0.1", 2, 2)).toEqual({
      id: 1,
      evseId: 2,
    });
  });
  it("without a run connector nothing changes", () => {
    const r = resolveCall({
      call: call({ connectorId: 1 }),
      nodeId: "n",
      ocppVersion: "OCPP-1.6J",
      transactionId: "",
      tokens: new Map(),
      now: 0,
    });
    expect(JSON.parse(r.payload!)).toEqual({ connectorId: 1 });
  });
});

describe("the stderr tail is redacted before it is cut (#1166 review)", () => {
  const secret = "S3cr3t-Value";
  const run = async (redact: boolean) => {
    const runner = createShellHookRunner({
      commands: {
        h: `printf 'xxxxxxxxxx%s%s' "${secret}" "$(head -c 1996 /dev/zero | tr '\\0' b)" >&2; exit 3`,
      },
      timeoutMs: 5000,
      ...(redact ? { redact: createRedactor([secret]) } : {}),
    });
    return runner.run(
      "h",
      {
        cpId: "P",
        connectorId: 1,
        evseId: 1,
        idToken: "",
        transactionId: "",
      },
      new AbortController().signal,
    );
  };
  it("without a redactor the cut can leave the end of a secret", async () => {
    const r = await run(false);
    expect(r.stderrTail.length).toBe(2000);
    expect(r.stderrTail.startsWith("alue")).toBe(true);
  });
  it("with one, no part of the secret is left, and the tail is still at most 2000", async () => {
    const r = await run(true);
    expect(r.stderrTail).not.toContain("alue");
    expect(r.stderrTail).not.toContain("S3cr3t");
    expect(r.stderrTail.length).toBeLessThanOrEqual(2000);
    expect(r.stderrTail.endsWith("b")).toBe(true);
  });
});
