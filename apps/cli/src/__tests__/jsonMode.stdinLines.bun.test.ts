import { afterEach, describe, expect, it } from "bun:test";

import {
  startMockCsms,
  type MockCsms,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/__tests__/mockCsms";

/** `--json` stdin handling: non-object lines and stdin EOF. */
const MAIN = new URL("../main.ts", import.meta.url).pathname;

let csms: MockCsms | null = null;

afterEach(async () => {
  await csms?.stop();
  csms = null;
});

function spawnJsonMode(url: string) {
  return Bun.spawn(
    [
      process.execPath,
      MAIN,
      "--cp-id",
      "cp-json-stdin",
      "--ws-url",
      url,
      "--ocpp-version",
      "OCPP-1.6J",
      "--json",
      "--log-to-stderr",
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  );
}

type Sink = { write(s: string): unknown; flush(): unknown; end(): unknown };

function responses(out: string): Array<Record<string, unknown>> {
  return out
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((m) => typeof m.ok === "boolean");
}

describe("json mode: stdin lines", () => {
  it("answers a JSON line that is not an object and keeps running", async () => {
    csms = startMockCsms();
    const child = spawnJsonMode(csms.url);
    const sink = child.stdin as unknown as Sink;
    sink.write("null\n");
    sink.write("[1,2]\n");
    sink.write('{"id":"2","command":"status"}\n');
    sink.flush();
    sink.end();
    await child.exited;
    const out = await new Response(child.stdout as ReadableStream).text();
    const err = await new Response(child.stderr as ReadableStream).text();
    expect(err).not.toContain("TypeError");
    const res = responses(out);
    const failures = res.filter((r) => r.ok === false && r.id === null);
    expect(failures.length).toBe(2);
    expect(res.some((r) => r.id === "2" && r.ok === true)).toBe(true);
  }, 30_000);

  it("writes the answers of in-flight commands before exiting on stdin EOF", async () => {
    csms = startMockCsms();
    const child = spawnJsonMode(csms.url);
    const sink = child.stdin as unknown as Sink;
    sink.write('{"id":"7","command":"connect"}\n');
    sink.flush();
    sink.end();
    const code = await child.exited;
    const out = await new Response(child.stdout as ReadableStream).text();
    expect(code).toBe(0);
    expect(responses(out).some((r) => r.id === "7")).toBe(true);
  }, 30_000);
});
