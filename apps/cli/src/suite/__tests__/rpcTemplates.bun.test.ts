import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { expectsDisconnect } from "../inProcessDriver";
import {
  startScriptedCsms,
  type BadAnswer,
  type BadMessageScript,
  type ScriptedCsms,
} from "./scriptedCsms";

/**
 * The `rpc-*` templates (#1169) against a scripted CSMS: for every kind of bad
 * message, each way a CSMS can react (right code, other code, CALLRESULT,
 * closed socket, silence) must give the outcome the template promises.
 */

const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

interface Result {
  outcome: string;
  reason?: string;
  assertions: Array<{
    id: string;
    status: string;
    severity: string;
    detail?: string;
  }>;
}

async function runTemplate(
  version: "1.6" | "2.0.1",
  select: string,
  badMessages: BadMessageScript,
): Promise<{ result: Result; server: ScriptedCsms }> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: version === "2.0.1",
    badMessages,
  });
  servers.push(server);
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "RPC01",
      "--ocpp-version",
      version === "1.6" ? "OCPP-1.6J" : "OCPP-2.0.1",
      "--tag",
      "rpc",
      "--select",
      select,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as { results: Result[] };
  expect(json.results).toHaveLength(1);
  return { result: json.results[0], server };
}

const VERSIONS = [
  { version: "1.6", suffix: "16" },
  { version: "2.0.1", suffix: "201" },
] as const;

const callError = (code: string, id?: string): BadAnswer => ({
  kind: "callerror",
  code,
  ...(id === undefined ? {} : { id }),
});
const callResult: BadAnswer = { kind: "callresult" };
const close: BadAnswer = { kind: "close" };
const silence: BadAnswer = { kind: "silence" };

/** The JSON lists the assertions that did not pass: usable means not listed. */
function stillUsable(result: Result): boolean {
  return !result.assertions.some((a) => a.id === "station-still-usable");
}

function badAssertion(result: Result) {
  const found = result.assertions.find((a) => a.id === "bad-message-answered");
  expect(found).toBeDefined();
  return found!;
}

describe("rpc templates are opt-in and tolerate the connection loss they provoke", () => {
  it("are tagged rpc, outside the default set, and declare their reconnects", () => {
    for (const { suffix } of VERSIONS) {
      for (const kind of [
        "unknown-action",
        "malformed-frame",
        "invalid-payload",
        "reconnect-after-reboot",
      ]) {
        expect(expectsDisconnect(`rpc-${kind}-${suffix}`)).toBe(true);
      }
    }
    // Not loosened for the templates that expect no connection loss.
    expect(expectsDisconnect("cert16-tc001-cold-boot")).toBe(false);
    expect(expectsDisconnect("cert201-cold-boot")).toBe(false);
  });
});

describe.each(VERSIONS)("unknown action ($version)", ({ version, suffix }) => {
  const select = `rpc-unknown-action-${suffix}`;
  const run = (unknownAction: BadAnswer) =>
    runTemplate(version, select, { unknownAction });

  it("NotImplemented passes, and the station is still usable", async () => {
    const { result, server } = await run(callError("NotImplemented"));
    expect(result.outcome).toBe("PASS");
    expect(result.assertions).toEqual([]);
    expect(server.actions[0]).toContain("NoSuchAction");
    expect(server.actions[0]).toContain("Heartbeat");
  }, 60_000);

  it("NotSupported passes with a warning", async () => {
    const { result } = await run(callError("NotSupported"));
    expect(result.outcome).toBe("WARN");
    expect(badAssertion(result)).toMatchObject({
      status: "failed",
      severity: "warning",
    });
  }, 60_000);

  it("another code fails and names the expected one", async () => {
    const { result } = await run(callError("InternalError"));
    expect(result.outcome).toBe("FAIL");
    const a = badAssertion(result);
    expect(a.severity).toBe("failure");
    expect(a.detail).toContain("InternalError");
    expect(a.detail).toContain("NotImplemented");
  }, 60_000);

  it("a CALLRESULT fails", async () => {
    const { result } = await run(callResult);
    expect(result.outcome).toBe("FAIL");
    expect(badAssertion(result).detail).toContain("CALLRESULT");
  }, 60_000);

  it("a closed socket fails (an answer is required) and the station reconnects", async () => {
    const { result, server } = await run(close);
    expect(result.outcome).toBe("FAIL");
    const a = badAssertion(result);
    expect(a.severity).toBe("failure");
    expect(a.detail).toContain("closed the WebSocket");
    // The station was reconnected and answered a Heartbeat on the new socket.
    expect(server.actions.length).toBeGreaterThanOrEqual(2);
    expect(server.actions.at(-1)).toContain("Heartbeat");
    expect(stillUsable(result)).toBe(true);
  }, 90_000);

  it("silence fails", async () => {
    const { result } = await run(silence);
    expect(result.outcome).toBe("FAIL");
    expect(badAssertion(result).detail).toContain("did not answer");
  }, 60_000);
});

describe.each(VERSIONS)("malformed frame ($version)", ({ version, suffix }) => {
  const select = `rpc-malformed-frame-${suffix}`;
  const run = (malformed: BadAnswer) =>
    runTemplate(version, select, { malformed });
  const right = version === "1.6" ? "FormationViolation" : "RpcFrameworkError";

  it(`${right} with the frame's id passes`, async () => {
    const { result } = await run(callError(right));
    expect(result.outcome).toBe("PASS");
  }, 60_000);

  it('the id "-1" of an unreadable message passes', async () => {
    const { result } = await run(callError(right, "-1"));
    expect(result.outcome).toBe("PASS");
  }, 60_000);

  it("another id passes only with a warning", async () => {
    const { result } = await run(callError(right, ""));
    expect(result.outcome).toBe("WARN");
    expect(badAssertion(result).detail).toContain('"-1"');
  }, 60_000);

  it("an unrelated code fails", async () => {
    const { result } = await run(callError("NotImplemented"));
    expect(result.outcome).toBe("FAIL");
  }, 60_000);

  it("a CALLRESULT fails", async () => {
    const { result } = await run(callResult);
    expect(result.outcome).toBe("FAIL");
  }, 60_000);

  it("a closed socket is a warning, and the station is usable after the reconnect", async () => {
    const { result } = await run(close);
    expect(result.outcome).toBe("WARN");
    expect(badAssertion(result)).toMatchObject({
      status: "failed",
      severity: "warning",
    });
    expect(stillUsable(result)).toBe(true);
  }, 90_000);

  it("silence is a warning", async () => {
    const { result } = await run(silence);
    expect(result.outcome).toBe("WARN");
    expect(badAssertion(result).severity).toBe("warning");
  }, 60_000);
});

describe.each(VERSIONS)("invalid payload ($version)", ({ version, suffix }) => {
  const select = `rpc-invalid-payload-${suffix}`;
  const run = (invalidPayload: BadAnswer) =>
    runTemplate(version, select, { invalidPayload });
  const right =
    version === "1.6"
      ? "OccurenceConstraintViolation"
      : "OccurrenceConstraintViolation";

  it(`${right} passes`, async () => {
    const { result } = await run(callError(right));
    expect(result.outcome).toBe("PASS");
  }, 60_000);

  it("TypeConstraintViolation passes with a warning", async () => {
    const { result } = await run(callError("TypeConstraintViolation"));
    expect(result.outcome).toBe("WARN");
  }, 60_000);

  it("the other version's spelling of the code fails", async () => {
    const wrong =
      version === "1.6"
        ? "OccurrenceConstraintViolation"
        : "OccurenceConstraintViolation";
    const { result } = await run(callError(wrong));
    expect(result.outcome).toBe("FAIL");
  }, 60_000);

  it("a CALLRESULT fails", async () => {
    const { result } = await run(callResult);
    expect(result.outcome).toBe("FAIL");
    expect(badAssertion(result).detail).toContain("CALLRESULT");
  }, 60_000);

  it(
    version === "1.6"
      ? "a closed socket fails"
      : "a closed socket is a warning (the specification allows dropping the message)",
    async () => {
      const { result } = await run(close);
      expect(result.outcome).toBe(version === "1.6" ? "FAIL" : "WARN");
    },
    90_000,
  );

  it(
    version === "1.6" ? "silence fails" : "silence is a warning",
    async () => {
      const { result } = await run(silence);
      expect(result.outcome).toBe(version === "1.6" ? "FAIL" : "WARN");
    },
    60_000,
  );
});

describe.each(VERSIONS)(
  "reconnect after reboot ($version)",
  ({ version, suffix }) => {
    it("passes when the CSMS accepts the second boot and answers a Heartbeat", async () => {
      const { result, server } = await runTemplate(
        version,
        `rpc-reconnect-after-reboot-${suffix}`,
        {},
      );
      expect(result.outcome).toBe("PASS");
      expect(server.actions).toHaveLength(2);
      expect(server.actions[1]).toContain("BootNotification");
      expect(server.actions[1]).toContain("Heartbeat");
    }, 90_000);
  },
);
