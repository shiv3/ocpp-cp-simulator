import { afterEach, describe, expect, it } from "bun:test";
import { runSuiteCommand } from "../suiteCommand";
import { startScriptedCsms, type ScriptedCsms } from "./scriptedCsms";

/**
 * The `specRefs` of the templates that judge a CSMS answer without a status to
 * compare (E01.FR.12, E02.FR.02, E03.FR.02, J01.FR.18, J02.FR.19, N07.FR.03,
 * N08.FR.02, 1.6:4.7) and the unknown-KeyCode Authorize (C04.FR.01) are only
 * honest if the run fails when the CSMS breaks the requirement. A scripted
 * CSMS that answers as the specification says gives PASS, one that does not
 * gives FAIL.
 */
const servers: ScriptedCsms[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

type Answers = NonNullable<Parameters<typeof startScriptedCsms>[0]["answers"]>;

async function outcomeOf(
  version: "1.6" | "2.0.1",
  select: string,
  script: { answers?: Answers; byToken?: Record<string, string> } = {},
): Promise<string> {
  const server = startScriptedCsms({
    boot: () => ({ status: "Accepted", interval: 300 }),
    ocpp201: version === "2.0.1",
    ...(script.answers ? { answers: script.answers } : {}),
    ...(script.byToken ? { authorizeByToken: script.byToken } : {}),
  });
  servers.push(server);
  let out = "";
  await runSuiteCommand(
    [
      "run",
      "--ws-url",
      server.url,
      "--cp-id",
      "ANSWERS01",
      "--ocpp",
      version,
      "--select",
      select,
      "--json",
    ],
    { stdout: (t) => void (out += t), stderr: () => undefined },
  );
  const json = JSON.parse(out) as { results: Array<{ outcome: string }> };
  expect(json.results).toHaveLength(1);
  return json.results[0]!.outcome;
}

describe("C04.FR.01: an unknown KeyCode is refused", () => {
  const id = "cert201-authorize-keycode-invalid";
  const token = "CERT-KEYCODE-INV";
  it("PASS when the CSMS answers Invalid", async () => {
    expect(
      await outcomeOf("2.0.1", id, { byToken: { [token]: "Invalid" } }),
    ).toBe("PASS");
  }, 60_000);
  it.each(["Accepted", "Unknown"])(
    "FAIL when the CSMS answers %s",
    async (status) => {
      expect(
        await outcomeOf("2.0.1", id, { byToken: { [token]: status } }),
      ).toBe("FAIL");
    },
    60_000,
  );
});

describe.each(["cert201-charging-plugin-first", "cert201-charging-id-first"])(
  "E01.FR.12 and J02.FR.19: %s",
  (id) => {
    it("PASS when the TransactionEvent with the idToken is answered with an idTokenInfo", async () => {
      expect(await outcomeOf("2.0.1", id)).toBe("PASS");
    }, 60_000);
    it("FAIL when the answer has no idTokenInfo", async () => {
      expect(
        await outcomeOf("2.0.1", id, { answers: { TransactionEvent: {} } }),
      ).toBe("FAIL");
    }, 60_000);
  },
);

// A CALLERROR makes the station retry for a minute, so one template shows it.
it("J02.FR.19: FAIL when a TransactionEvent is answered with a CALLERROR", async () => {
  expect(
    await outcomeOf("2.0.1", "cert201-charging-plugin-first", {
      answers: { TransactionEvent: "callerror" },
    }),
  ).toBe("FAIL");
}, 120_000);

describe.each([
  ["1.6", "cert16-meter-values", "MeterValues"],
  ["2.0.1", "cert201-meter-values", "MeterValues"],
  ["2.0.1", "cert201-notify-event", "NotifyEvent"],
] as const)("%s %s: every %s is answered", (version, id, action) => {
  it("PASS when the CSMS answers", async () => {
    expect(await outcomeOf(version, id)).toBe("PASS");
  }, 60_000);
  it("FAIL when the CSMS answers with a CALLERROR", async () => {
    expect(
      await outcomeOf(version, id, { answers: { [action]: "callerror" } }),
    ).toBe("FAIL");
  }, 60_000);
});

describe("N07.FR.03: the NotifyEventResponse is empty", () => {
  it("FAIL when the CSMS adds a field", async () => {
    expect(
      await outcomeOf("2.0.1", "cert201-notify-event", {
        answers: { NotifyEvent: { status: "Accepted" } },
      }),
    ).toBe("FAIL");
  }, 60_000);
});
