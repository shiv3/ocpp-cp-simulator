import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionProbeResult } from "@ocpp-cp-simulator/contracts/index";

const { probeConnection, probeViaDaemon } = vi.hoisted(() => ({
  probeConnection: vi.fn(),
  probeViaDaemon: vi.fn(),
}));
vi.mock(
  "@ocpp-cp-simulator/core/cp/infrastructure/transport/ws/connectionProbe",
  () => ({ probeConnection }),
);
vi.mock("../client", () => ({ probeViaDaemon }));

import { formatVerdict, runCpProbeCommand } from "../cli/cpProbeCommand";

// docs/entities/cli.md "cp probe": flags of a charge point, not of a server or
// client mode; SOAP versions are refused; exit 0 only for an ok verdict, 1
// otherwise (including a probe that could not run); `--json` prints the verdict
// object on one line; without it `ok: <url> (subprotocol ...)` or
// `failed: <code> at <stage>` with URL, message and hint, then warnings.

const BASE = ["--cp-id", "CP001", "--ws-url", "ws://csms.invalid/ocpp"];

function verdict(
  over: Partial<ConnectionProbeResult> = {},
): ConnectionProbeResult {
  return {
    ok: true,
    code: "ok",
    stage: "open",
    url: "ws://csms.invalid/ocpp/CP001",
    message: "opened",
    offeredSubprotocols: ["ocpp1.6"],
    subprotocol: "ocpp1.6",
    durationMs: 12.4,
    warnings: [],
    ...over,
  } as ConnectionProbeResult;
}

function failed(
  over: Partial<ConnectionProbeResult> = {},
): ConnectionProbeResult {
  return verdict({
    ok: false,
    code: "credentials_refused",
    stage: "upgrade",
    httpStatus: 401,
    message: "the CSMS answered 401",
    subprotocol: undefined,
    ...over,
  });
}

let out: string[];
let err: string[];

beforeEach(() => {
  out = [];
  err = [];
  probeConnection.mockReset();
  probeViaDaemon.mockReset();
  vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => {
    out.push(String(s));
    return true;
  }) as never);
  vi.spyOn(process.stderr, "write").mockImplementation(((s: string) => {
    err.push(String(s));
    return true;
  }) as never);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runCpProbeCommand refusals", () => {
  it.each([
    ["--daemon", ["--daemon"]],
    ["--http-port", ["--http-port", "9700"]],
    ["--send", ["--send", "status"]],
    ["--events", ["--events"]],
    ["--stop", ["--stop"]],
  ])("refuses %s with exit 1 and does not dial", async (_name, extra) => {
    let code: number | string;
    try {
      code = await runCpProbeCommand([...BASE, ...extra]);
    } catch (e) {
      // parseArgs may refuse the flag combination itself (process.exit(1)).
      code = (e as Error).message;
    }
    expect([1, "process.exit(1)"]).toContain(code);
    expect(probeConnection).not.toHaveBeenCalled();
    expect(probeViaDaemon).not.toHaveBeenCalled();
    expect(out.join("")).toBe("");
  });

  it("names the refusal when --daemon is given", async () => {
    let code: number | string;
    try {
      code = await runCpProbeCommand([...BASE, "--daemon"]);
    } catch (e) {
      code = (e as Error).message;
    }
    expect([1, "process.exit(1)"]).toContain(code);
    expect(err.join("")).toMatch(/Error:/);
  });

  it.each(["OCPP-1.2", "OCPP-1.5", "OCPP-1.6S"])(
    "refuses the SOAP version %s: it has no WebSocket handshake",
    async (version) => {
      const code = await runCpProbeCommand([
        ...BASE,
        "--ocpp-version",
        version,
      ]);
      expect(code).toBe(1);
      expect(err.join("")).toContain("SOAP");
      expect(probeConnection).not.toHaveBeenCalled();
    },
  );
});

describe("runCpProbeCommand exit status and output", () => {
  it("exits 0 and prints the ok line for an ok verdict", async () => {
    probeConnection.mockResolvedValue(verdict());
    const code = await runCpProbeCommand(BASE);
    expect(code).toBe(0);
    expect(out.join("")).toBe(
      "ok: ws://csms.invalid/ocpp/CP001 (subprotocol ocpp1.6), 12 ms\n",
    );
  });

  it("exits 1 for a failed verdict", async () => {
    probeConnection.mockResolvedValue(failed());
    expect(await runCpProbeCommand(BASE)).toBe(1);
    expect(out.join("")).toContain("failed: credentials_refused at upgrade");
  });

  it("exits 1 when the probe could not run, naming the error on stderr", async () => {
    probeConnection.mockRejectedValue(new Error("boom"));
    expect(await runCpProbeCommand(BASE)).toBe(1);
    expect(err.join("")).toBe("Error: boom\n");
    expect(out.join("")).toBe("");
  });

  it("--json prints the verdict object on one line", async () => {
    const v = failed({ hint: "check the password" });
    probeConnection.mockResolvedValue(v);
    const code = await runCpProbeCommand([...BASE, "--json"]);
    expect(code).toBe(1);
    const text = out.join("");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(v)));
  });

  it("--json with an ok verdict exits 0", async () => {
    probeConnection.mockResolvedValue(verdict());
    expect(await runCpProbeCommand([...BASE, "--json"])).toBe(0);
    expect(JSON.parse(out.join("")).ok).toBe(true);
  });

  it("with --http-url the daemon runs the probe, not this process", async () => {
    probeViaDaemon.mockResolvedValue(verdict());
    const code = await runCpProbeCommand([
      ...BASE,
      "--http-url",
      "http://127.0.0.1:9700",
    ]);
    expect(code).toBe(0);
    expect(probeViaDaemon).toHaveBeenCalledTimes(1);
    expect(probeConnection).not.toHaveBeenCalled();
  });
});

describe("formatVerdict", () => {
  it("ok: url, subprotocol and rounded duration", () => {
    expect(formatVerdict(verdict({ durationMs: 12.6 }))).toBe(
      "ok: ws://csms.invalid/ocpp/CP001 (subprotocol ocpp1.6), 13 ms\n",
    );
  });

  it("ok without an agreed subprotocol omits the parenthesis", () => {
    expect(formatVerdict(verdict({ subprotocol: undefined }))).toBe(
      "ok: ws://csms.invalid/ocpp/CP001, 12 ms\n",
    );
  });

  it("failed: code at stage with url and message lines", () => {
    expect(
      formatVerdict(
        failed({ code: "dns_failure", stage: "dns", httpStatus: undefined }),
      ),
    ).toBe(
      "failed: dns_failure at dns\n" +
        "  url:     ws://csms.invalid/ocpp/CP001\n" +
        "  message: the CSMS answered 401\n",
    );
  });

  it("failed with an HTTP status shows it after the stage", () => {
    expect(formatVerdict(failed()).split("\n")[0]).toBe(
      "failed: credentials_refused at upgrade (HTTP 401)",
    );
  });

  it("failed adds the hint and the redirect location when present", () => {
    const text = formatVerdict(
      failed({
        code: "redirected",
        httpStatus: 301,
        hint: "use the new URL",
        location: "wss://new.example/ocpp",
      }),
    );
    expect(text).toContain("  hint:    use the new URL\n");
    expect(text).toContain("  location: wss://new.example/ocpp\n");
  });

  it("every warning follows as its own line, for ok and failed alike", () => {
    expect(formatVerdict(verdict({ warnings: ["w1", "w2"] }))).toBe(
      "ok: ws://csms.invalid/ocpp/CP001 (subprotocol ocpp1.6), 12 ms\n" +
        "warning: w1\nwarning: w2\n",
    );
    expect(formatVerdict(failed({ warnings: ["w1"] }))).toMatch(
      /\nwarning: w1\n$/,
    );
  });

  it.each([
    ["invalid_url", "config"],
    ["dns_failure", "dns"],
    ["connection_refused", "tcp"],
    ["tls_untrusted_certificate", "tls"],
    ["path_not_found", "upgrade"],
    ["subprotocol_not_agreed", "subprotocol"],
    ["timeout", "handshake"],
  ] as const)("renders failed code %s at stage %s", (code, stage) => {
    expect(
      formatVerdict(failed({ code, stage, httpStatus: undefined })).split(
        "\n",
      )[0],
    ).toBe(`failed: ${code} at ${stage}`);
  });
});
