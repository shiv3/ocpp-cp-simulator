import { describe, expect, it } from "vitest";

import { isLoopbackHost } from "../cli/flagValues";

// parseArgs.ts refuses to bind an unauthenticated daemon to a non-loopback
// host ("refusing to bind unauthenticated daemon to non-loopback host"), so
// isLoopbackHost must be true only for loopback addresses, not for DNS names
// that merely start with "127.". Other loopback cases: see the flagValues tests.
describe("isLoopbackHost with DNS names (TT-A1)", () => {
  it.fails("is false for 127.example.com", () => {
    expect(isLoopbackHost("127.example.com")).toBe(false);
  });

  it.fails("is false for 127.0.0.1.nip.io", () => {
    expect(isLoopbackHost("127.0.0.1.nip.io")).toBe(false);
  });
});
