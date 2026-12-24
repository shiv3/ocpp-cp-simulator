import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import type { ConnectionProbeResult } from "@ocpp-cp-simulator/contracts/index";
import * as client from "../../client";
import { formatVerdict, runCpProbeCommand } from "../cpProbeCommand";

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

let stdout = "";
let stderr = "";
const real = {
  exit: process.exit,
  out: process.stdout.write,
  err: process.stderr.write,
};
beforeEach(() => {
  stdout = "";
  stderr = "";
  process.exit = ((code?: number) => {
    throw new Exit(code ?? 0);
  }) as typeof process.exit;
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
});
afterEach(() => {
  process.exit = real.exit;
  process.stdout.write = real.out;
  process.stderr.write = real.err;
});

/** Runs the command; a parser exit counts as that exit code. */
async function probe(argv: string[]): Promise<number> {
  try {
    return await runCpProbeCommand(argv);
  } catch (err) {
    if (err instanceof Exit) return err.code;
    throw err;
  }
}

let server: ReturnType<typeof Bun.serve>;
let base = "";
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/denied/")) {
        return new Response("no", { status: 401 });
      }
      if (url.pathname.startsWith("/ocpp/")) {
        const ok = srv.upgrade(req, {
          headers: { "Sec-WebSocket-Protocol": "ocpp1.6" },
          data: undefined,
        });
        if (ok) return undefined;
      }
      return new Response("not found", { status: 404 });
    },
    websocket: { message() {}, open() {} },
  });
  base = `ws://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

describe("cp probe exit status", () => {
  it("0 and a one-line verdict when the handshake opens with the offered subprotocol", async () => {
    const code = await probe(["--cp-id", "CP1", "--ws-url", `${base}/ocpp`]);
    expect(code).toBe(0);
    expect(stdout).toMatch(
      /^ok: ws:\/\/127\.0\.0\.1:\d+\/ocpp\/CP1 \(subprotocol ocpp1\.6\), \d+ ms\n$/,
    );
  });

  it("--json prints the verdict object on one line", async () => {
    const code = await probe([
      "--cp-id",
      "CP1",
      "--ws-url",
      `${base}/ocpp`,
      "--json",
    ]);
    expect(code).toBe(0);
    const lines = stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      ok: true,
      code: "ok",
      stage: "open",
    });
  });

  it("1 and the failure code, stage and HTTP status when the server refuses the upgrade", async () => {
    const code = await probe(["--cp-id", "CP1", "--ws-url", `${base}/denied`]);
    expect(code).toBe(1);
    expect(stdout).toContain(
      "failed: credentials_refused at upgrade (HTTP 401)",
    );
  });

  it("--json prints a failed verdict on one line too, exit 1", async () => {
    const code = await probe([
      "--cp-id",
      "CP1",
      "--ws-url",
      `${base}/denied`,
      "--json",
    ]);
    expect(code).toBe(1);
    const lines = stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      ok: false,
      code: "credentials_refused",
      stage: "upgrade",
      httpStatus: 401,
    });
  });

  // The CSMS would accept a probe from this process: the results show that
  // --http-url hands it to the daemon.
  it("--http-url runs the probe on the daemon; its verdict or failure decides", async () => {
    const argv = [
      "--cp-id",
      "CP1",
      "--ws-url",
      `${base}/ocpp`,
      "--http-url",
      "http://127.0.0.1:9700",
    ];
    const daemon = spyOn(client, "probeViaDaemon");
    try {
      daemon.mockResolvedValueOnce({
        ok: true,
        code: "ok",
        stage: "open",
        url: "ws://from-daemon/CP1",
        message: "opened",
        offeredSubprotocols: ["ocpp1.6"],
        durationMs: 1,
        warnings: [],
      });
      expect(await probe(argv)).toBe(0);
      expect(stdout).toBe("ok: ws://from-daemon/CP1, 1 ms\n");

      stdout = "";
      daemon.mockRejectedValueOnce(new Error("boom"));
      expect(await probe(argv)).toBe(1);
      expect(stderr).toBe("Error: boom\n");
      expect(stdout).toBe("");
      expect(daemon).toHaveBeenCalledTimes(2);
    } finally {
      daemon.mockRestore();
    }
  });

  it("1 for a path the server does not know", async () => {
    const code = await probe(["--cp-id", "CP1", "--ws-url", `${base}/missing`]);
    expect(code).toBe(1);
    expect(stdout).toContain("failed:");
  });

  it("1 for a port nobody listens on, without sending an OCPP message", async () => {
    const closed = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response(""),
    });
    const port = closed.port;
    closed.stop(true);
    const code = await probe([
      "--cp-id",
      "CP1",
      "--ws-url",
      `ws://127.0.0.1:${port}/ocpp`,
    ]);
    expect(code).toBe(1);
    expect(stdout).toContain("failed: connection_refused");
  });

  it.each([
    ["--daemon"],
    ["--http-port", "9999"],
    ["--send", "status"],
    ["--events"],
    ["--stop"],
  ])("refuses the server and client flag %s with exit 1", async (...flags) => {
    const code = await probe([
      "--cp-id",
      "CP1",
      "--ws-url",
      "ws://127.0.0.1:1/ocpp",
      ...(flags as string[]),
    ]);
    expect(code).toBe(1);
    expect(stderr).toContain(
      "cp probe takes the connection flags of a charge point",
    );
    expect(stdout).toBe("");
  });

  it.each(["OCPP-1.2", "OCPP-1.5", "OCPP-1.6S"])(
    "refuses the SOAP version %s, which has no WebSocket handshake",
    async (version) => {
      const code = await probe([
        "--cp-id",
        "CP1",
        "--ws-url",
        "ws://127.0.0.1:1/ocpp",
        "--ocpp-version",
        version,
      ]);
      expect(code).toBe(1);
      expect(stderr).toContain("the SOAP versions have none");
    },
  );

  it("a missing --cp-id is the parser's refusal, exit 1", async () => {
    expect(await probe(["--ws-url", `${base}/ocpp`])).toBe(1);
    expect(stderr).toContain("--cp-id is required");
  });
});

describe("formatVerdict", () => {
  const base: ConnectionProbeResult = {
    ok: false,
    code: "path_not_found",
    stage: "upgrade",
    url: "ws://h/ocpp/CP1",
    message: "the server answered 404",
    offeredSubprotocols: ["ocpp1.6"],
    durationMs: 3.4,
    warnings: [],
  };
  it("a success is one line with the subprotocol and the rounded duration", () => {
    expect(
      formatVerdict({
        ...base,
        ok: true,
        code: "ok",
        stage: "open",
        subprotocol: "ocpp2.0.1",
        durationMs: 12.6,
      }),
    ).toBe("ok: ws://h/ocpp/CP1 (subprotocol ocpp2.0.1), 13 ms\n");
  });
  it("a success without a subprotocol omits the parentheses", () => {
    expect(
      formatVerdict({ ...base, ok: true, code: "ok", stage: "open" }),
    ).toBe("ok: ws://h/ocpp/CP1, 3 ms\n");
  });
  it("a failure lists code, stage, url and message, then the optional hint and location", () => {
    expect(formatVerdict(base)).toBe(
      "failed: path_not_found at upgrade\n  url:     ws://h/ocpp/CP1\n  message: the server answered 404\n",
    );
    const full = formatVerdict({
      ...base,
      httpStatus: 301,
      hint: "check the path",
      location: "wss://other/x",
    });
    expect(full).toContain("failed: path_not_found at upgrade (HTTP 301)");
    expect(full).toContain("  hint:    check the path");
    expect(full).toContain("  location: wss://other/x");
  });
  it("warnings follow whether the probe passed or failed", () => {
    expect(
      formatVerdict({ ...base, warnings: ["id doubled", "scheme upgraded"] }),
    ).toMatch(/warning: id doubled\nwarning: scheme upgraded\n$/);
    expect(
      formatVerdict({
        ...base,
        ok: true,
        code: "ok",
        stage: "open",
        warnings: ["w"],
      }),
    ).toMatch(/\nwarning: w\n$/);
  });
});
