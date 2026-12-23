import { describe, expect, it } from "vitest";

import { isLoopbackHost } from "../cli/flagValues";

describe("isLoopbackHost", () => {
  it.each([
    "127.0.0.1",
    "127.1.2.3",
    "127.255.255.255",
    "localhost",
    "LOCALHOST",
    "::1",
    "[::1]",
    "  127.0.0.1 ",
  ])("accepts the loopback literal %s", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each([
    "127.example.com",
    "127.0.0.1.evil.test",
    "127.0.0.1.nip.io",
    "127.0.0",
    "127.0.0.256",
    "127.0.0.1.5",
    "127.a.b.c",
    "0.0.0.0",
    "::",
    "10.0.0.1",
    "192.168.1.5",
    "example.com",
    "",
  ])("rejects the non-loopback host %s", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});
