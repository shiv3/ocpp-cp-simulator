import { afterEach, describe, expect, it } from "bun:test";
import { compileSchema, errorsOf, loadSchema } from "./schemas";
import {
  type JsonModeSession,
  startJsonMode,
  startStubCsms,
  type StubCsms,
} from "./tckHarness";

// CONTRACT TEST (#346): the JSON Lines frames the CLI prints validate against
// packages/contracts/schema/json-lines.schema.json, and the schema still tells
// a frame that broke the contract from one that did not. The schema is the
// published description of the surface; docs/concepts/contract-stability.md is
// the policy. Do not loosen the schema to make a changed output pass: that is
// a contract change (see the policy for what needs an alias period).

const validate = compileSchema("json-lines.schema.json");

describe("json-lines.schema.json", () => {
  it("is a versioned draft-07 schema", () => {
    const schema = loadSchema("json-lines.schema.json");
    expect(schema["$schema"]).toBe("http://json-schema.org/draft-07/schema#");
    expect(schema["x-contractVersion"]).toBe(1);
  });

  it.each([
    ["request", { id: "1", command: "connect" }],
    ["request with params", { id: "1", command: "x", params: { a: 1 } }],
    ["response without data", { id: "1", ok: true }],
    ["response with data", { id: "1", ok: true, data: { started: true } }],
    ["lookup answer with no match", { id: "1", ok: true, data: null }],
    ["response to an unparsable line", { id: null, ok: false, error: "x" }],
    ["error response", { id: "1", ok: false, error: "boom" }],
    [
      "event",
      {
        event: "boot_notification",
        data: {},
        timestamp: "2026-01-01T00:00:00Z",
      },
    ],
    ["a member added later", { id: "1", ok: true, extra: [1] }],
  ])("accepts %s", (_name, frame) => {
    expect(validate(frame), errorsOf(validate)).toBe(true);
  });

  it.each([
    ["ok:true that is also an event", { id: "1", ok: true, event: "x" }],
    ["error response without error", { id: "1", ok: false }],
    ["response without ok", { id: "1" }],
    ["event without timestamp", { event: "connected", data: {} }],
    [
      "event carrying ok",
      { event: "connected", data: {}, timestamp: "t", ok: true },
    ],
    [
      "event name not snake_case",
      { event: "BootNotification", data: {}, timestamp: "t" },
    ],
  ])("rejects %s", (_name, frame) => {
    expect(validate(frame)).toBe(false);
  });
});

let csms: StubCsms | undefined;
let cp: JsonModeSession | undefined;

afterEach(async () => {
  cp?.kill();
  await csms?.stop();
  cp = undefined;
  csms = undefined;
});

describe("TCK contract: every JSON line the CLI prints fits the schema (#346)", () => {
  it("responses and events of a connect / charge / scenario session", async () => {
    csms = startStubCsms();
    cp = startJsonMode(csms.url);
    await cp.request("connect");
    await cp.waitForLine((l) => l.includes('"event":"boot_notification"'));
    await cp.request("status");
    await cp.request("authorize", { tagId: "TAG1" });
    await cp.request("start_transaction", { connector: 1, tagId: "TAG1" });
    await cp.request("stop_transaction", { connector: 1 });
    await cp.request("no_such_command");
    await cp.request("start_transaction", { connector: "x" });
    await cp.request("load_scenario_template", {
      connector: 2,
      templateId: "cert16-tc001-cold-boot",
    });
    await cp.request("get_scenario", { connector: 2, scenarioId: "nope" });
    expect(await cp.end()).toBe(0);

    // The log lines (`[ts] [INFO] ...`) share stdout; frames are the `{` lines.
    const frames = cp.stdout.filter((l) => l.startsWith("{"));
    const kinds = new Set<string>();
    for (const line of frames) {
      const frame = JSON.parse(line) as Record<string, unknown>;
      expect(validate(frame), `${line}\n${errorsOf(validate)}`).toBe(true);
      kinds.add("event" in frame ? "event" : frame.ok ? "ok" : "error");
    }
    // The session produced all three kinds, so the loop above proved each.
    expect([...kinds].sort()).toEqual(["error", "event", "ok"]);
  }, 60_000);
});
