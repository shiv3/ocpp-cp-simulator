import { describe, expect, it } from "vitest";

import { effectiveBootOnReconnect } from "../bootOnReconnect";

describe("effectiveBootOnReconnect: the option and the 2.x key BootOnReconnect", () => {
  it("is the option when there is no key (1.6), and spec when neither is set", () => {
    expect(effectiveBootOnReconnect(undefined, undefined)).toBe("spec");
    expect(effectiveBootOnReconnect("spec", undefined)).toBe("spec");
    expect(effectiveBootOnReconnect("always", undefined)).toBe("always");
    expect(effectiveBootOnReconnect("never", undefined)).toBe("never");
  });

  it("the key's default is option === always, so an untouched key changes nothing", () => {
    expect(effectiveBootOnReconnect("always", true)).toBe("always");
    expect(effectiveBootOnReconnect("spec", false)).toBe("spec");
    expect(effectiveBootOnReconnect("never", false)).toBe("never");
  });

  it("a later write of the key wins: true is always, false after always is spec", () => {
    expect(effectiveBootOnReconnect("spec", true)).toBe("always");
    expect(effectiveBootOnReconnect("never", true)).toBe("always");
    expect(effectiveBootOnReconnect("always", false)).toBe("spec");
  });
});
