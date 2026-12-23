import { describe, expect, test } from "bun:test";
import type { Server as SocketIoServer } from "socket.io";
import { registerSocketAuth } from "../rpc/socketAuth";

type Middleware = (
  socket: { handshake: { auth?: unknown; headers?: unknown } },
  next: (err?: Error) => void,
) => void;

const expected = { username: "admin", password: "s3cret" };

function middlewareFor(
  creds: { username: string; password: string } | undefined,
): Middleware {
  let installed: Middleware | undefined;
  const io = {
    use(fn: Middleware) {
      installed = fn;
    },
  } as unknown as SocketIoServer;
  registerSocketAuth(io, creds as never);
  if (!installed) throw new Error("no middleware installed");
  return installed;
}

/** The result of the middleware: null when it let the socket in. */
function run(
  mw: Middleware,
  handshake: { auth?: unknown; headers?: unknown },
): string | null {
  let result: string | null | undefined;
  mw({ handshake }, (err) => {
    result = err ? err.message : null;
  });
  if (result === undefined) throw new Error("next was never called");
  return result;
}

const basic = (user: string, pass: string): string =>
  `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

describe("registerSocketAuth", () => {
  test("no expected credentials lets every handshake in", () => {
    const mw = middlewareFor(undefined);
    expect(run(mw, {})).toBeNull();
    expect(run(mw, { auth: { user: "x", pass: "y" } })).toBeNull();
  });

  test("a handshake with nothing is refused as unauthorized", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, {})).toBe("unauthorized");
    expect(run(mw, { auth: {}, headers: {} })).toBe("unauthorized");
  });

  test("auth payload with user/pass is accepted", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, { auth: { user: "admin", pass: "s3cret" } })).toBeNull();
  });

  test("auth payload with username/password is accepted", () => {
    const mw = middlewareFor(expected);
    expect(
      run(mw, { auth: { username: "admin", password: "s3cret" } }),
    ).toBeNull();
  });

  test("a wrong password or user in the payload is refused", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, { auth: { user: "admin", pass: "nope" } })).toBe(
      "unauthorized",
    );
    expect(run(mw, { auth: { user: "root", pass: "s3cret" } })).toBe(
      "unauthorized",
    );
  });

  test("a prefix or a longer value of the right one is refused", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, { auth: { user: "admin", pass: "s3cre" } })).toBe(
      "unauthorized",
    );
    expect(run(mw, { auth: { user: "admin", pass: "s3cretx" } })).toBe(
      "unauthorized",
    );
  });

  test("a payload missing one half is refused", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, { auth: { user: "admin" } })).toBe("unauthorized");
    expect(run(mw, { auth: { pass: "s3cret" } })).toBe("unauthorized");
  });

  test("non-string payload values are refused", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, { auth: { user: 1, pass: 2 } })).toBe("unauthorized");
    expect(run(mw, { auth: "admin:s3cret" })).toBe("unauthorized");
    expect(run(mw, { auth: null })).toBe("unauthorized");
  });

  test("a Basic Authorization header on a plain record is accepted", () => {
    const mw = middlewareFor(expected);
    expect(
      run(mw, { headers: { authorization: basic("admin", "s3cret") } }),
    ).toBeNull();
  });

  test("a wrong Basic header is refused", () => {
    const mw = middlewareFor(expected);
    expect(
      run(mw, { headers: { authorization: basic("admin", "wrong") } }),
    ).toBe("unauthorized");
  });

  test("a Bearer header is not Basic credentials", () => {
    const mw = middlewareFor(expected);
    expect(run(mw, { headers: { authorization: "Bearer s3cret" } })).toBe(
      "unauthorized",
    );
  });

  test("a repeated header array uses its first entry", () => {
    const mw = middlewareFor(expected);
    expect(
      run(mw, { headers: { authorization: [basic("admin", "s3cret")] } }),
    ).toBeNull();
    expect(run(mw, { headers: { authorization: [42] } })).toBe("unauthorized");
  });

  test("a Headers instance is read through get()", () => {
    const mw = middlewareFor(expected);
    const headers = new Headers({ authorization: basic("admin", "s3cret") });
    expect(run(mw, { headers })).toBeNull();
    const bad = new Headers({ authorization: basic("admin", "bad") });
    expect(run(mw, { headers: bad })).toBe("unauthorized");
  });

  test("a valid payload wins even when the header is wrong", () => {
    const mw = middlewareFor(expected);
    expect(
      run(mw, {
        auth: { user: "admin", pass: "s3cret" },
        headers: { authorization: basic("x", "y") },
      }),
    ).toBeNull();
  });

  test("a valid header wins even when the payload is wrong", () => {
    const mw = middlewareFor(expected);
    expect(
      run(mw, {
        auth: { user: "x", pass: "y" },
        headers: { authorization: basic("admin", "s3cret") },
      }),
    ).toBeNull();
  });

  test("multi-byte credentials compare by bytes", () => {
    const mw = middlewareFor({ username: "ユーザー", password: "パス" });
    expect(run(mw, { auth: { user: "ユーザー", pass: "パス" } })).toBeNull();
    expect(run(mw, { auth: { user: "ユーザー", pass: "パズ" } })).toBe(
      "unauthorized",
    );
  });
});
