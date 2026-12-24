import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The daemon in the image runs with --unsafe-remote and no authentication, so
// the compose file publishes its port on the host's loopback address unless
// HTTP_BIND says otherwise, and the docs' `docker run` examples do the same.
const REPO_ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");

describe("published daemon port", () => {
  it("compose publishes the daemon on 127.0.0.1 by default", () => {
    const ports = [
      ...read("docker-compose.yml").matchAll(/^\s+- "(.+:9700)"$/gm),
    ].map((m) => m[1]);
    expect(ports).toEqual(["${HTTP_BIND:-127.0.0.1}:${HTTP_PORT:-9700}:9700"]);
  });

  it("every docker run example in the image page publishes on 127.0.0.1", () => {
    const runs = [
      ...read("docs/entities/docker-image.md").matchAll(
        /^docker run\b.*?-p (\S+)/gm,
      ),
    ].map((m) => m[1]);
    expect(runs.length).toBeGreaterThan(0);
    for (const publish of runs) expect(publish).toMatch(/^127\.0\.0\.1:/);
  });
});
