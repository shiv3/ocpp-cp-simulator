import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The script of the composite action (#1171) with a stub `docker` that writes
 * its arguments, one per NUL-terminated entry, and exits with $STUB_EXIT. The
 * container path itself is proven by the self-test workflow in CI.
 */
const SCRIPT = join(import.meta.dir, "..", "suite-action.sh");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** The arguments docker was called with, or undefined when it was not called. */
  docker: string[] | undefined;
  summary: string;
  output: string;
  workspace: string;
}

function run(
  inputs: Record<string, string>,
  extra: Record<string, string> = {},
  prepare: (workspace: string) => void = () => undefined,
): Run {
  const root = mkdtempSync(join(tmpdir(), "suite-action-"));
  dirs.push(root);
  const workspace = join(root, "ws");
  const bin = join(root, "bin");
  mkdirSync(workspace);
  mkdirSync(bin);
  const log = join(root, "docker.args");
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a" >> "${log}"; case "$a" in *:/results) dir="\${a%:/results}";; esac; done\nif [ -n "\${STUB_SUMMARY:-}" ]; then printf '%s\\n' "$STUB_SUMMARY" > "$dir/summary.md"; fi\nexit "\${STUB_EXIT:-0}"\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  prepare(workspace);
  const stepSummary = join(root, "step-summary.md");
  const stepOutput = join(root, "step-output.txt");
  writeFileSync(stepSummary, "");
  writeFileSync(stepOutput, "");
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: root,
    GITHUB_WORKSPACE: workspace,
    GITHUB_STEP_SUMMARY: stepSummary,
    GITHUB_OUTPUT: stepOutput,
    ACTION_REPOSITORY: "Shiv3/ocpp-cp-simulator",
    ACTION_REF: "v1.2.3",
    SUITE_IN_WS_URL: "ws://127.0.0.1:9000/ocpp",
    SUITE_IN_CP_ID: "CP01",
    // The defaults of action.yml.
    SUITE_IN_JUNIT: "junit.xml",
    SUITE_IN_HTML: "report.html",
    ...extra,
  };
  for (const [k, v] of Object.entries(inputs)) env[`SUITE_IN_${k}`] = v;
  const r = Bun.spawnSync(["bash", SCRIPT], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: r.exitCode,
    stdout: r.stdout.toString(),
    stderr: r.stderr.toString(),
    docker: existsSync(log)
      ? readFileSync(log, "utf8").split("\0").slice(0, -1)
      : undefined,
    summary: readFileSync(stepSummary, "utf8"),
    output: readFileSync(stepOutput, "utf8"),
    workspace,
  };
}

const after = (docker: string[], image: string): string[] =>
  docker.slice(docker.indexOf(image) + 1);

describe("the action's script (#1171)", () => {
  it("runs the image of the release tag with the suite arguments", () => {
    const r = run({ OCPP: "2.0.1", LENIENT: "true", FAIL_ON_SKIP: "true" });
    expect(r.status).toBe(0);
    const image = "ghcr.io/shiv3/ocpp-cp-simulator:1.2.3";
    expect(r.docker).toContain(image);
    expect(after(r.docker!, image)).toEqual([
      "suite",
      "run",
      "--ws-url",
      "ws://127.0.0.1:9000/ocpp",
      "--cp-id",
      "CP01",
      "--ocpp=2.0.1",
      "--lenient",
      "--fail-on-skip",
      "--junit=/results/junit.xml",
      "--html=/results/report.html",
      "--summary=/results/summary.md",
    ]);
    expect(r.docker).toContain("--network");
    expect(r.docker![r.docker!.indexOf("--network") + 1]).toBe("host");
    expect(r.docker).toContain("--rm");
    expect(r.output).toContain("exit-code=0");
  });

  it("the exit status of the suite is the step's, and the outputs and the summary are still written", () => {
    const r = run({}, { STUB_EXIT: "1", STUB_SUMMARY: "## summary" });
    expect(r.status).toBe(1);
    expect(r.output).toContain("exit-code=1");
    expect(r.output).toContain("results-dir=");
    expect(r.summary).toContain("## summary");
  });

  describe("the image", () => {
    const image = (ref: string, over: Record<string, string> = {}) =>
      run(over, { ACTION_REF: ref });
    it("X.Y, X and a pre-release follow the tags docker-publish.yml makes", () => {
      expect(image("v0.10.1").docker).toContain(
        "ghcr.io/shiv3/ocpp-cp-simulator:0.10.1",
      );
      expect(image("v0.10").docker).toContain(
        "ghcr.io/shiv3/ocpp-cp-simulator:0.10",
      );
      expect(image("v1").docker).toContain("ghcr.io/shiv3/ocpp-cp-simulator:1");
      expect(image("v1.2.3-rc.1").docker).toContain(
        "ghcr.io/shiv3/ocpp-cp-simulator:1.2.3-rc.1",
      );
    });
    it("v0 has no image tag and says so", () => {
      const r = image("v0");
      expect(r.status).toBe(2);
      expect(r.docker).toBeUndefined();
      expect(r.stdout).toContain("::error::");
      expect(r.stdout).toContain("v0");
    });
    it("a branch, a commit and a local path are refused, never latest", () => {
      for (const ref of [
        "main",
        "feat/x",
        "3d3c42e5aac5ba805825da76410c181273ba90b1",
        "",
      ]) {
        const r = image(ref);
        expect(r.status).toBe(2);
        expect(r.docker).toBeUndefined();
        expect(r.stdout).toContain("set the image input");
        expect(r.stdout).not.toContain("latest");
      }
    });
    it("the image input overrides the ref", () => {
      const r = image("main", { IMAGE: "ocpp-cp-sim:ci" });
      expect(r.status).toBe(0);
      expect(r.docker).toContain("ocpp-cp-sim:ci");
    });
    it("a bad image input is refused", () => {
      for (const bad of ["--privileged", "a b", "x;y", "$(id)"]) {
        expect(run({ IMAGE: bad }).status).toBe(2);
      }
    });
  });

  describe("hostile inputs stay data", () => {
    const hostile = [
      "has space",
      `quote'single"double`,
      "$(touch PWNED)",
      "`touch PWNED`",
      "a;touch PWNED",
      "line1\nline2",
    ];
    it("select and tag values are single arguments, and nothing is executed", () => {
      for (const value of hostile) {
        const r = run({ SELECT: value.replace(/\n/g, "\n") });
        expect(r.status).toBe(0);
        expect(existsSync(join(r.workspace, "PWNED"))).toBe(false);
        expect(existsSync("PWNED")).toBe(false);
        const selects = r.docker!.filter((a) => a.startsWith("--select="));
        // the lines of a value become one argument each, none is split on a space or a quote
        expect(selects).toEqual(
          value
            .split(/[\n,]/)
            .map((v) => `--select=${v.trim()}`)
            .filter((s) => s !== "--select="),
        );
      }
    });
    it("exclude values are --exclude arguments, one per value", () => {
      const r = run({ EXCLUDE: "cert16-tc07, =cert16-tc01\nrpc-*" });
      expect(r.status).toBe(0);
      expect(r.docker!.filter((a) => a.startsWith("--exclude="))).toEqual([
        "--exclude=cert16-tc07",
        "--exclude==cert16-tc01",
        "--exclude=rpc-*",
      ]);
      expect(run({ EXCLUDE: "-x" }).status).not.toBe(0);
    });
    it("a url or cp-id with spaces, quotes and $() is one argument", () => {
      const r = run({
        WS_URL: "ws://h/o cp\"'$(touch PWNED)`x`",
        CP_ID: "id with 'quotes' $(touch PWNED)",
      });
      expect(r.status).toBe(0);
      expect(r.docker).toContain("ws://h/o cp\"'$(touch PWNED)`x`");
      expect(r.docker).toContain("id with 'quotes' $(touch PWNED)");
      expect(existsSync(join(r.workspace, "PWNED"))).toBe(false);
    });
    it("a value that starts with -- is refused before docker runs", () => {
      for (const key of ["WS_URL", "CP_ID", "BASIC_AUTH_USER"]) {
        const r = run({ [key]: "--privileged" });
        expect(r.status).toBe(2);
        expect(r.docker).toBeUndefined();
      }
      const select = run({ SELECT: "--evil" });
      expect(select.status).toBe(2);
      expect(select.docker).toBeUndefined();
      expect(run({ TAG: "-x" }).status).toBe(2);
    });
    it("a value cannot forge a workflow command in a message", () => {
      const r = run({ OCPP: "1.6\n::error::forged" });
      expect(r.status).toBe(2);
      expect(r.stdout).not.toMatch(/\n::error::forged/);
      expect(
        r.stdout.split("\n").filter((l) => l.startsWith("::")).length,
      ).toBe(1);
    });
    it("paths cannot leave the workspace", () => {
      for (const bad of [
        "../x",
        "/etc/passwd",
        "a/../../b",
        "-x",
        "a b",
        "$(id)",
      ]) {
        expect(run({ RESULTS_DIR: bad }).status).toBe(2);
        expect(run({ PROFILE: bad }).status).toBe(2);
      }
      for (const bad of ["a/b.xml", "../j.xml", ".hidden", "-j", "a b"]) {
        expect(run({ JUNIT: bad }).status).toBe(2);
        expect(run({ HTML: bad }).status).toBe(2);
      }
      const link = run({ RESULTS_DIR: "out" }, {}, (ws) =>
        symlinkSync("/tmp", join(ws, "out")),
      );
      expect(link.status).toBe(2);
      expect(link.docker).toBeUndefined();
    });
    it("booleans, versions, numbers and networks are checked", () => {
      expect(run({ LENIENT: "yes" }).status).toBe(2);
      expect(run({ FAIL_ON_SKIP: "1" }).status).toBe(2);
      expect(run({ OCPP: "9" }).status).toBe(2);
      expect(run({ SECURITY_PROFILE: "4" }).status).toBe(2);
      expect(run({ TEMPLATE_TIMEOUT: "10; id" }).status).toBe(2);
      expect(run({ DOCKER_NETWORK: "--privileged" }).status).toBe(2);
      expect(run({ DOCKER_NETWORK: "a b" }).status).toBe(2);
      expect(run({ DOCKER_NETWORK: "ci_net" }).status).toBe(0);
    });
  });

  describe("secrets and variables", () => {
    it("credentials in the url are refused", () => {
      const r = run({ WS_URL: "wss://user:pw@csms.example/ocpp" });
      expect(r.status).toBe(2);
      expect(r.docker).toBeUndefined();
      expect(r.stdout).not.toContain("pw@");
    });
    it("a secret reaches docker by name only, never as a value", () => {
      const r = run(
        { HOOK_ENV: "CSMS_API_TOKEN, MISSING_ONE" },
        {
          OCPP_CP_BASIC_AUTH_PASSWORD: "S3cret-Value-1",
          OCPP_CP_AUTHORIZATION_KEY: "K3y-Value-2",
          CSMS_API_TOKEN: "T0ken-Value-3",
        },
      );
      expect(r.status).toBe(0);
      const flags = r.docker!;
      for (const name of [
        "OCPP_CP_BASIC_AUTH_PASSWORD",
        "OCPP_CP_AUTHORIZATION_KEY",
        "CSMS_API_TOKEN",
      ]) {
        expect(flags[flags.indexOf(name) - 1]).toBe("-e");
      }
      expect(flags).not.toContain("MISSING_ONE");
      const everything = [r.stdout, r.stderr, ...flags].join("\n");
      for (const value of ["S3cret-Value-1", "K3y-Value-2", "T0ken-Value-3"]) {
        expect(everything).not.toContain(value);
      }
    });
    it("hook-env names are checked", () => {
      for (const bad of [
        "a b",
        "1X",
        "PATH",
        "LD_PRELOAD",
        "BUN_INSTALL",
        "x;y",
        "$(id)",
      ]) {
        expect(run({ HOOK_ENV: bad }).status).toBe(2);
      }
      expect(run({ HOOK_ENV: "A_B\nC_D" }).status).toBe(0);
    });
    it("the profile and the client key are mounted read-only, one file each", () => {
      const r = run(
        {
          PROFILE: "ci/profile.yaml",
          TLS_KEY: "ci/key.pem",
          TLS_CERT: "ci/cert.pem",
          TLS_CA: "ci/ca.pem",
        },
        {},
        (ws) => {
          mkdirSync(join(ws, "ci"));
          for (const f of ["profile.yaml", "key.pem", "cert.pem", "ca.pem"]) {
            writeFileSync(join(ws, "ci", f), "x");
          }
        },
      );
      expect(r.status).toBe(0);
      const mounts = r.docker!.filter((a) => /:ro$/.test(a));
      expect(
        mounts.some((m) => m.endsWith("/ci/key.pem:/run/ocpp/tls-key:ro")),
      ).toBe(true);
      expect(
        mounts.some((m) => m.endsWith("/ci/profile.yaml:/run/ocpp/profile:ro")),
      ).toBe(true);
      expect(r.docker).toContain("--profile=/run/ocpp/profile");
      const i = r.docker!.indexOf("--tls-key");
      expect(r.docker![i + 1]).toBe("/run/ocpp/tls-key");
      // the workspace is read-only, the results directory is the only writable mount
      const writable = r.docker!.filter(
        (a, idx) => r.docker![idx - 1] === "-v" && !a.endsWith(":ro"),
      );
      expect(writable).toHaveLength(1);
      expect(writable[0]).toContain(":/results");
    });
    it("the deviations ledger is mounted read-only and passed with the stale flag", () => {
      const r = run(
        { DEVIATIONS: "ci/dev.yaml", FAIL_ON_STALE_DEVIATION: "true" },
        {},
        (ws) => {
          mkdirSync(join(ws, "ci"));
          writeFileSync(join(ws, "ci", "dev.yaml"), "deviations: []\n");
        },
      );
      expect(r.status).toBe(0);
      expect(
        r.docker!.some((m) =>
          m.endsWith("/ci/dev.yaml:/run/ocpp/deviations:ro"),
        ),
      ).toBe(true);
      expect(r.docker).toContain("--deviations=/run/ocpp/deviations");
      expect(r.docker).toContain("--fail-on-stale-deviation");
      expect(run({ DEVIATIONS: "nope.yaml" }).status).toBe(2);
      expect(run({ FAIL_ON_STALE_DEVIATION: "maybe" }).status).toBe(2);
    });
    it("a missing profile file is refused", () => {
      const r = run({ PROFILE: "nope.yaml" });
      expect(r.status).toBe(2);
      expect(r.docker).toBeUndefined();
    });
  });

  it("reports are written as the runner user", () => {
    const r = run({});
    const i = r.docker!.indexOf("--user");
    expect(r.docker![i + 1]).toMatch(/^\d+:\d+$/);
  });

  it("an empty junit or html turns that report off", () => {
    const r = run({ JUNIT: "", HTML: "" }, {});
    expect(r.docker!.some((a) => a.startsWith("--junit"))).toBe(false);
    expect(r.docker!.some((a) => a.startsWith("--html"))).toBe(false);
  });
  describe("results-dir and the report files", () => {
    it("creates nothing outside the workspace through a symlinked parent", () => {
      let outside = "";
      const r = run({ RESULTS_DIR: "link/deep/er" }, {}, (ws) => {
        outside = join(ws, "..", "outside");
        mkdirSync(outside);
        symlinkSync(outside, join(ws, "link"));
      });
      expect(r.status).toBe(2);
      expect(r.docker).toBeUndefined();
      expect(existsSync(join(outside, "deep"))).toBe(false);
    });
    it("still creates a new directory inside the workspace", () => {
      const r = run({ RESULTS_DIR: "a/b/c" });
      expect(r.status).toBe(0);
      expect(existsSync(join(r.workspace, "a", "b", "c"))).toBe(true);
    });
    it("refuses names that collide", () => {
      expect(run({ JUNIT: "r.xml", HTML: "r.xml" }).status).toBe(2);
      expect(run({ JUNIT: "summary.md" }).status).toBe(2);
      expect(run({ HTML: "summary.md" }).status).toBe(2);
      expect(run({ JUNIT: "summary.md" }).docker).toBeUndefined();
      expect(run({ JUNIT: "a.xml", HTML: "b.html" }).status).toBe(0);
    });
    it("deletes the previous reports of the invocation, and only those", () => {
      const r = run({}, { STUB_EXIT: "127" }, (ws) => {
        const dir = join(ws, "ocpp-cp-sim-results");
        mkdirSync(dir);
        for (const f of [
          "junit.xml",
          "report.html",
          "summary.md",
          "other.txt",
        ]) {
          writeFileSync(join(dir, f), "old green run");
        }
      });
      const dir = join(r.workspace, "ocpp-cp-sim-results");
      expect(r.status).toBe(127);
      expect(existsSync(join(dir, "junit.xml"))).toBe(false);
      expect(existsSync(join(dir, "report.html"))).toBe(false);
      expect(existsSync(join(dir, "summary.md"))).toBe(false);
      expect(existsSync(join(dir, "other.txt"))).toBe(true);
      expect(r.summary).not.toContain("old green run");
    });
  });
});
